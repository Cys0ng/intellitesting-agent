import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AgentStep, generateTests, TestGenerationResponse } from './backend';
import { ChatEntry, Session, SessionStore, SourceContext } from './sessions';
import { parseResults } from './results';
import { RunnerFactory } from './runners/RunnerFactory';
import { previewAndApply, ProposedContentProvider } from './apply';
import { devLog } from './devlog';

type ToWebview = { command: string; [key: string]: unknown };

/**
 * The IntelliTesting chat, shown as a view in its own activity-bar container.
 * One conversation per source file; the view shows the conversation of the file the
 * developer last generated tests for (or opened the chat from).
 */
export class ChatViewProvider implements vscode.WebviewViewProvider {
    static readonly viewId = 'intellitesting.chat';

    private view?: vscode.WebviewView;
    private ready = false;
    private queue: ToWebview[] = [];
    private currentFile?: string;
    private abort?: AbortController;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly sessions: SessionStore,
        private readonly proposed: ProposedContentProvider,
    ) {}

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        this.ready = false;
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.extensionUri, 'src', 'webview'),
                vscode.Uri.joinPath(this.extensionUri, 'media'),
            ],
        };
        view.webview.html = this.html(view.webview);
        view.webview.onDidReceiveMessage(m => this.onMessage(m).catch(err =>
            this.post({ command: 'toast', level: 'error', text: String(err?.message ?? err) })));
        view.onDidDispose(() => { this.view = undefined; this.ready = false; });
    }

    // ----- entry points (commands) -------------------------------------------------

    /** "Generate Unit Tests" on the current selection. */
    async generateForSelection(editor: vscode.TextEditor): Promise<void> {
        const selectedCode = editor.document.getText(editor.selection);
        if (!selectedCode.trim()) {
            vscode.window.showWarningMessage('IntelliTesting: select the code you want tests for first.');
            return;
        }
        if (this.abort) {
            vscode.window.showWarningMessage('IntelliTesting: the agent is still working. Stop it or wait for it to finish.');
            return;
        }
        const file = vscode.workspace.asRelativePath(editor.document.uri);
        const source: SourceContext = {
            selectedCode,
            selectionRange: { start: editor.selection.start.line, end: editor.selection.end.line },
            languageId: editor.document.languageId,
        };
        if (file !== this.currentFile) {
            // The chat is not showing this file's conversation (e.g. a fresh window after F5):
            // start a new one instead of bringing back, and sending, an old transcript.
            // "Show Chat History" still opens a saved conversation on purpose.
            await this.sessions.clear(file);
        }
        const session = await this.sessions.update(file, s => { s.source = source; });
        devLog('generate_selection', { file, freshSession: session.history.length === 0 });
        await this.show(file);
        if (session.history.length === 0) {
            await this.append(file, { role: 'system', content: `Generating tests for the selection in ${path.basename(file)} (${source.languageId})…` });
        } else {
            await this.append(file, { role: 'system', content: `New selection (lines ${source.selectionRange.start + 1}–${source.selectionRange.end + 1}). Generating tests…` });
        }
        await this.generate(file);
    }

    /** "Show Chat History": open the conversation of the active file. */
    async showChat(): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        await this.show(editor ? vscode.workspace.asRelativePath(editor.document.uri) : this.currentFile);
    }

    // ----- webview messages --------------------------------------------------------

    private async onMessage(msg: any): Promise<void> {
        switch (msg.command) {
            case 'webviewReady':
                this.ready = true;
                this.render();
                this.queue.splice(0).forEach(m => this.view?.webview.postMessage(m));
                return;
            case 'userMessage':
                return this.onUserMessage(msg.text ?? '', msg.specification ?? '', msg.display);
            case 'cancel':
                this.abort?.abort();
                return;
            case 'newChat':
                if (this.currentFile) {
                    const source = this.sessions.get(this.currentFile).source;
                    await this.sessions.clear(this.currentFile);
                    if (source) { await this.sessions.update(this.currentFile, s => { s.source = source; }); }
                }
                this.render();
                return;
            case 'generateSelection': {
                const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
                if (!editor) {
                    this.post({ command: 'toast', level: 'warning', text: 'Open a file and select the code you want tests for.' });
                    return;
                }
                return this.generateForSelection(editor);
            }
            case 'applyTest':
                devLog('apply', { path: msg.path, count: msg.count ?? 0, code: msg.code });
                await previewAndApply(this.proposed, workspaceRoot(), msg.path, msg.code, msg.count ?? 0);
                return;
            case 'runTests':
                return this.runTests(msg.code, msg.language, msg.ids ?? [], msg.suite);
        }
    }

    private async onUserMessage(text: string, specification: string, display?: string): Promise<void> {
        const file = this.currentFile;
        if (!file || !this.sessions.get(file).source) {
            this.post({ command: 'toast', level: 'warning', text: 'Select some code in the editor and click the beaker icon to start.' });
            return;
        }
        if (this.abort) { return; }
        const content = (specification ? '[Spec Provided]\n' : '') + text;
        await this.sessions.update(file, s => { if (specification) { s.spec = specification; } });
        await this.append(file, { role: 'user', content, display });
        await this.generate(file, text);
    }

    // ----- agent --------------------------------------------------------------------

    private async generate(file: string, instruction?: string): Promise<void> {
        const session = this.sessions.get(file);
        const source = session.source!;
        const config = vscode.workspace.getConfiguration('intellitesting');
        const backendUrl = config.get<string>('backendUrl', 'http://127.0.0.1:8000');
        const apiKey = config.get<string>('deepseekApiKey', '') || undefined;
        const framework = config.get<string>('testFramework') || (source.languageId === 'python' ? 'pytest' : 'junit');

        const steps: AgentStep[] = [];
        const started = Date.now();
        this.abort = new AbortController();
        this.post({ command: 'setBusy', value: true });

        let response: TestGenerationResponse | undefined;
        let failure: string | undefined;
        const request = {
            file_content: readSource(file),
            file_path: file,
            selected_code: source.selectedCode,
            selection_range: source.selectionRange,
            language: source.languageId,
            configuration: {},
            framework,
            instruction,
            specification: session.spec || undefined,
            // the new user message (if any) is sent as `instruction`, not as history
            chat_history: SessionStore.backendHistory(session).slice(0, instruction ? -1 : undefined),
        };
        devLog('generate_request', { backendUrl, request: { ...request, file_content: `<${request.file_content.length} chars>` } });
        try {
            response = await generateTests(backendUrl, request, apiKey, step => {
                const timed: AgentStep = { ...step, atMs: Date.now() - started };
                steps.push(timed);
                this.post({ command: 'agentStep', step: timed, elapsedMs: timed.atMs });
            }, this.abort.signal);
        } catch (err: any) {
            failure = err?.name === 'AbortError' ? 'Stopped.' : `Could not reach the backend at ${backendUrl}: ${err?.message ?? err}`;
        } finally {
            this.abort = undefined;
            this.post({ command: 'setBusy', value: false });
        }
        devLog('generate_response', { durationMs: Date.now() - started, failure, steps, response });

        if (steps.length > 0) {
            await this.sessions.update(file, s => { s.history.push({ role: 'trace', content: '', steps, durationMs: Date.now() - started }); });
        }
        if (failure) {
            await this.append(file, { role: failure === 'Stopped.' ? 'system' : 'error', content: failure });
            return;
        }
        await this.handleResponse(file, source.languageId, response!);
    }

    private async handleResponse(file: string, language: string, r: TestGenerationResponse): Promise<void> {
        const hasTests = !!r.test_cases?.length;
        if (r.interactive_questions) {
            await this.append(file, { role: 'assistant', content: r.interactive_questions, proposedPlan: r.proposed_plan?.length ? r.proposed_plan : undefined });
        }
        if (hasTests) {
            const payload = JSON.stringify({ imports_and_setup: r.imports_and_setup, test_cases: r.test_cases });
            await this.append(file, { role: 'assistant', content: payload, isCode: true, suggestedPath: r.suggested_file_path, language });
        }
        if (!r.interactive_questions && !hasTests) {
            await this.append(file, { role: 'error', content: r.error_message || 'The agent finished without producing tests. Try again or add a specification.' });
        }
    }

    // ----- running tests --------------------------------------------------------------

    private async runTests(code: string, language: string, ids: string[], suite?: string): Promise<void> {
        if (!RunnerFactory.isSupported(language)) {
            this.post({ command: 'testResults', suite, ids, results: Object.fromEntries(ids.map(id => [id, { status: 'error', message: `Running ${language} tests is not supported yet.` }])) });
            return;
        }
        this.post({ command: 'testsRunning', suite, ids });
        const root = workspaceRoot();
        const sourceFile = this.currentFile ? path.resolve(root, this.currentFile) : undefined;
        const result = await RunnerFactory.getRunner(language).run(code, root, sourceFile);
        const results = parseResults(language, ids, result.stdout, result.stderr, result.passed);
        devLog('run_tests', { language, ids, sourceFile, code, passed: result.passed, stdout: result.stdout, stderr: result.stderr, results });
        this.post({ command: 'testResults', suite, ids, results });
    }

    // ----- rendering ------------------------------------------------------------------

    private async show(file?: string): Promise<void> {
        this.currentFile = file;
        await vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`);
        this.render();
    }

    private render(): void {
        if (!this.ready) { return; }
        const session: Session | undefined = this.currentFile ? this.sessions.get(this.currentFile) : undefined;
        this.post({
            command: 'reset',
            file: this.currentFile ?? null,
            language: session?.source?.languageId ?? null,
            spec: session?.spec ?? '',
            selection: session?.source?.selectionRange ?? null,
            busy: !!this.abort,
        });
        session?.history.forEach(entry => this.post({ command: 'addEntry', entry }));
    }

    private async append(file: string, entry: ChatEntry): Promise<void> {
        await this.sessions.update(file, s => { s.history.push(entry); });
        if (file === this.currentFile) { this.post({ command: 'addEntry', entry }); }
    }

    private post(message: ToWebview): void {
        if (this.view && this.ready) {
            this.view.webview.postMessage(message);
        } else if (message.command !== 'reset' && message.command !== 'addEntry') {
            this.queue.push(message); // reset/addEntry are rebuilt by render() once ready
        }
    }

    private html(webview: vscode.Webview): string {
        const asset = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...p)).toString();
        const nonce = [...Array(32)].map(() => Math.random().toString(36)[2]).join('');
        const csp = [
            `default-src 'none'`,
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `script-src 'nonce-${nonce}'`,
            `img-src ${webview.cspSource} data:`,
            `font-src ${webview.cspSource}`,
        ].join('; ');
        const template = fs.readFileSync(vscode.Uri.joinPath(this.extensionUri, 'src', 'webview', 'index.html').fsPath, 'utf-8');
        return template
            .replace('{{csp}}', csp)
            .replace(/{{nonce}}/g, nonce)
            .replace('{{styleUri}}', asset('src', 'webview', 'style.css'))
            .replace('{{hljsThemeUri}}', asset('media', 'vendor', 'hljs-themes.css'))
            .replace('{{hljsUri}}', asset('media', 'vendor', 'highlight.min.js'))
            .replace('{{scriptUri}}', asset('src', 'webview', 'main.js'));
    }
}

function workspaceRoot(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
}

/** Current text of a workspace file: the open editor's buffer if any, otherwise disk. */
function readSource(relativePath: string): string {
    const open = vscode.workspace.textDocuments.find(d => vscode.workspace.asRelativePath(d.uri) === relativePath);
    if (open) { return open.getText(); }
    try { return fs.readFileSync(path.join(workspaceRoot(), relativePath), 'utf-8'); } catch { return ''; }
}
