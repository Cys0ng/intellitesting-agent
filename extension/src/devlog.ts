import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Development-only JSON Lines log: <repo>/logs/extension/<date>.jsonl.
 * Active only when the extension runs from source (F5); a packaged install logs nothing.
 */
let logDir: string | undefined;

export function configureDevLog(context: vscode.ExtensionContext): void {
    if (context.extensionMode !== vscode.ExtensionMode.Development) { return; }
    logDir = path.resolve(context.extensionUri.fsPath, '..', 'logs', 'extension');
    try {
        fs.mkdirSync(logDir, { recursive: true });
    } catch {
        logDir = undefined;
    }
}

export function devLog(event: string, data: Record<string, unknown> = {}): void {
    if (!logDir) { return; }
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const file = path.join(logDir, `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.jsonl`);
    try {
        fs.appendFileSync(file, JSON.stringify({ ts: now.toISOString(), event, ...data }) + '\n', 'utf8');
    } catch {
        // logging must never break the extension
    }
}
