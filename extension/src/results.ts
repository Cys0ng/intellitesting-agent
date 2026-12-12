/** Turn raw test-runner output into a per-test verdict for the result badges. */

export type Verdict = 'pass' | 'fail' | 'error';
export interface TestVerdict { status: Verdict; message?: string; }

const MAX_MESSAGE = 1500;
const trim = (s: string) => (s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE) + '\n…' : s).trim();

/**
 * Assign a verdict to each requested test id.
 *  - If the run could not start at all (compile error, collection error), every test is an error.
 *  - Otherwise tests named in the runner's failure report fail, and the rest pass.
 */
export function parseResults(language: string, ids: string[], stdout: string, stderr: string, passed: boolean): Record<string, TestVerdict> {
    const out: Record<string, TestVerdict> = {};
    const failures = language === 'python' ? pytestFailures(stdout) : junit4Failures(stdout);
    const ranTests = language === 'python' ? /\d+ (passed|failed)/.test(stdout) : /Tests run:|OK \(\d+ tests?\)/.test(stdout);

    if (!passed && failures.size === 0 && !ranTests) {
        const message = trim([stderr, stdout].filter(Boolean).join('\n'));
        for (const id of ids) { out[id] = { status: 'error', message }; }
        return out;
    }
    for (const id of ids) {
        const f = failures.get(id);
        out[id] = f !== undefined ? { status: 'fail', message: trim(f) } : { status: 'pass' };
    }
    return out;
}

/** JUnit 4 (JUnitCore) prints "1) testName(com.pkg.ClassTest)" followed by the trace. */
export function junit4Failures(stdout: string): Map<string, string> {
    const failures = new Map<string, string>();
    const lines = stdout.split(/\r?\n/);
    const header = /^\d+\) ([\w$]+)\(([\w.$]+)\)\s*$/;
    for (let i = 0; i < lines.length; i++) {
        const m = header.exec(lines[i]);
        if (!m) { continue; }
        const body: string[] = [];
        for (let j = i + 1; j < lines.length && !header.test(lines[j]) && !lines[j].startsWith('FAILURES!!!'); j++) {
            // keep the message and the first frames that point into the test itself
            if (!lines[j].startsWith('\tat ') || body.filter(l => l.startsWith('\tat ')).length < 3) {
                body.push(lines[j]);
            }
        }
        failures.set(m[1], body.join('\n'));
    }
    return failures;
}

/** pytest with -rfE prints "FAILED path::test_name - message" in its short summary. */
export function pytestFailures(stdout: string): Map<string, string> {
    const failures = new Map<string, string>();
    const re = /^(?:FAILED|ERROR) \S*::(?:\w+::)?([\w\[\]-]+)(?: - (.*))?$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stdout)) !== null) {
        const name = m[1].replace(/\[.*\]$/, '');
        failures.set(name, m[2] ?? 'Failed');
    }
    return failures;
}
