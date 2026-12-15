/** Client for the IntelliTesting backend (FastAPI + LangGraph agent). */

export interface SelectionRange { start: number; end: number; }

export interface TestGenerationRequest {
    file_content: string;
    file_path?: string;
    selected_code: string;
    selection_range: SelectionRange;
    language: string;
    configuration: Record<string, unknown>;
    framework: string;
    instruction?: string;
    specification?: string;
    chat_history?: { role: string; content: string }[];
}

export interface TestCase { id: string; intent?: string; expected_behavior?: string; code: string; }
export interface PlanCase { scenario: string; inputs: string; expected_output: string; category?: string; rationale?: string; }

export interface TestGenerationResponse {
    status: string;
    imports_and_setup?: string;
    test_cases?: TestCase[];
    suggested_file_path?: string;
    interactive_questions?: string;
    proposed_plan?: PlanCase[];
    error_message?: string;
}

/** One progress event from the agent, shown on the timeline. */
export interface AgentStep { kind: string; title: string; detail?: string; /** ms since the run started */ atMs?: number; }

function headers(apiKey?: string): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) { h['X-DeepSeek-Api-Key'] = apiKey; }
    return h;
}

async function errorFrom(response: Response): Promise<Error> {
    let message = `Backend returned ${response.status}`;
    try {
        const data = await response.json() as any;
        message = data?.detail || data?.error_message || message;
    } catch { /* not JSON */ }
    return new Error(message);
}

/**
 * Ask the backend to generate tests, reporting the agent's progress through onStep.
 * Uses the streaming endpoint and falls back to the plain one on backends that do not
 * have it yet (for example an older deployment).
 */
export async function generateTests(
    backendUrl: string,
    body: TestGenerationRequest,
    apiKey: string | undefined,
    onStep: (step: AgentStep) => void,
    signal?: AbortSignal,
): Promise<TestGenerationResponse> {
    const base = backendUrl.replace(/\/+$/, '');
    const init = { method: 'POST', headers: headers(apiKey), body: JSON.stringify(body), signal };

    const response = await fetch(`${base}/generate_tests/stream`, init);
    if (response.status === 404 || response.status === 405) {
        onStep({ kind: 'start', title: 'Agent started (this backend does not stream progress)' });
        const plain = await fetch(`${base}/generate_tests`, init);
        if (!plain.ok) { throw await errorFrom(plain); }
        return await plain.json() as TestGenerationResponse;
    }
    if (!response.ok || !response.body) { throw await errorFrom(response); }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result: TestGenerationResponse | undefined;

    const handle = (line: string) => {
        if (!line.trim()) { return; }
        const event = JSON.parse(line);
        if (event.type === 'step') {
            onStep({ kind: event.kind, title: event.title, detail: event.detail });
        } else if (event.type === 'result') {
            result = event as TestGenerationResponse;
        } else if (event.type === 'error') {
            result = { status: 'error', error_message: event.message };
        }
    };

    for (;;) {
        const { done, value } = await reader.read();
        if (done) { break; }
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
            handle(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
        }
    }
    handle(buffer);
    return result ?? { status: 'error', error_message: 'The backend closed the connection without a result.' };
}
