import * as vscode from 'vscode';
import { ChatViewProvider } from './chatView';
import { SessionStore } from './sessions';
import { ProposedContentProvider } from './apply';
import { RunnerFactory } from './runners/RunnerFactory';
import { configureDevLog } from './devlog';

export function activate(context: vscode.ExtensionContext) {
    configureDevLog(context);
    RunnerFactory.configure(context.extensionUri.fsPath);

    const chat = new ChatViewProvider(
        context.extensionUri,
        new SessionStore(context.workspaceState),
        ProposedContentProvider.register(context),
    );

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(ChatViewProvider.viewId, chat, {
            webviewOptions: { retainContextWhenHidden: true },
        }),
        vscode.commands.registerCommand('extension.generateUnitTests', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showWarningMessage('IntelliTesting: open a file and select the code you want tests for.');
                return;
            }
            return chat.generateForSelection(editor);
        }),
        vscode.commands.registerCommand('extension.showTestingChat', () => chat.showChat()),
    );
}

export function deactivate() {}
