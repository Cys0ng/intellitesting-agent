import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

const SCHEME = 'intellitesting-proposed';

/** Serves proposed test files as read-only documents so they can be shown in a diff. */
export class ProposedContentProvider implements vscode.TextDocumentContentProvider {
    private readonly contents = new Map<string, string>();
    private readonly changed = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.changed.event;

    static register(context: vscode.ExtensionContext): ProposedContentProvider {
        const provider = new ProposedContentProvider();
        context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));
        return provider;
    }

    set(relativePath: string, content: string): vscode.Uri {
        const uri = vscode.Uri.from({ scheme: SCHEME, path: '/' + relativePath.replace(/\\/g, '/') });
        this.contents.set(uri.toString(), content);
        this.changed.fire(uri);
        return uri;
    }

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.contents.get(uri.toString()) ?? '';
    }
}

/**
 * Show the generated test file next to what is on disk, and write it only after the
 * developer confirms. Returns true if the file was written.
 */
export async function previewAndApply(
    proposed: ProposedContentProvider,
    workspaceRoot: string,
    relativePath: string,
    code: string,
    testCount: number,
): Promise<boolean> {
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('IntelliTesting: open a folder first, so the test file has somewhere to go.');
        return false;
    }
    const target = path.join(workspaceRoot, relativePath);
    const targetUri = vscode.Uri.file(target);
    const proposedUri = proposed.set(relativePath, code);
    const exists = fs.existsSync(target);
    const name = path.basename(relativePath);

    if (exists) {
        await vscode.commands.executeCommand('vscode.diff', targetUri, proposedUri, `${name}: current ↔ generated`, { preview: true });
    } else {
        await vscode.window.showTextDocument(proposedUri, { preview: true, viewColumn: vscode.ViewColumn.One });
    }

    const tests = `${testCount} test${testCount === 1 ? '' : 's'}`;
    const choice = await vscode.window.showInformationMessage(
        exists ? `Replace ${relativePath} with the ${tests} shown in the diff?` : `Create ${relativePath} with ${tests}?`,
        { modal: true },
        exists ? 'Replace File' : 'Create File',
    );
    if (!choice) { return false; }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, code, 'utf-8');
    await vscode.window.showTextDocument(targetUri, { preview: false, viewColumn: vscode.ViewColumn.One });
    vscode.window.setStatusBarMessage(`IntelliTesting: wrote ${relativePath}`, 4000);
    return true;
}
