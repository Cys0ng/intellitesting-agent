import * as vscode from 'vscode';
import { AgentStep, PlanCase } from './backend';

/** One entry of a chat transcript, as stored and as replayed into the webview. */
export interface ChatEntry {
    role: 'user' | 'assistant' | 'system' | 'error' | 'trace';
    /** Text sent to the backend as chat history (may differ from what is displayed). */
    content: string;
    /** Shorter text to display instead of `content`, e.g. for generated instructions. */
    display?: string;
    isCode?: boolean;
    suggestedPath?: string;
    language?: string;
    proposedPlan?: PlanCase[];
    steps?: AgentStep[];
    durationMs?: number;
}

/** The code a session is about, so follow-up questions work after a reload. */
export interface SourceContext {
    selectedCode: string;
    selectionRange: { start: number; end: number };
    languageId: string;
}

export interface Session { history: ChatEntry[]; spec: string; source?: SourceContext; }

const KEY = 'intellitesting.sessions';
const MAX_ENTRIES = 200;

/** Chat sessions per source file, kept in workspace state so they survive a reload. */
export class SessionStore {
    constructor(private readonly memento: vscode.Memento) {}

    private all(): Record<string, Session> {
        return this.memento.get<Record<string, Session>>(KEY, {});
    }

    get(file: string): Session {
        return this.all()[file] ?? { history: [], spec: '' };
    }

    async update(file: string, change: (s: Session) => void): Promise<Session> {
        const all = this.all();
        const session = all[file] ?? { history: [], spec: '' };
        change(session);
        session.history = session.history.slice(-MAX_ENTRIES);
        all[file] = session;
        await this.memento.update(KEY, all);
        return session;
    }

    async clear(file: string): Promise<void> {
        const all = this.all();
        delete all[file];
        await this.memento.update(KEY, all);
    }

    /** Chat history in the shape the backend expects (traces and errors are UI-only). */
    static backendHistory(session: Session): { role: string; content: string }[] {
        return session.history
            .filter(e => e.role === 'user' || e.role === 'assistant')
            .map(e => ({ role: e.role, content: e.content }));
    }
}
