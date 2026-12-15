export interface TestResult {
    passed: boolean;
    stdout: string;
    stderr: string;
}

export interface ITestRunner {
    /** @param sourceFile absolute path of the code under test, compiled alongside the tests where needed */
    run(code: string, workspaceRoot: string, sourceFile?: string): Promise<TestResult>;
}