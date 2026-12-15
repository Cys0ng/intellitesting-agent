import subprocess
import os
import tempfile
import re
from typing import Dict, Any

class TestRunner:
    @staticmethod
    def run_test(language: str, test_code: str, source_code: str = None) -> Dict[str, Any]:
        """Run a generated test file. For Java, pass the code under test so it is compiled alongside."""
        if language == "python":
            return PytestRunner.run(test_code)
        elif language == "java":
            return JUnitRunner.run(test_code, source_code)
        else:
            return {"error": f"Test execution not supported for {language}"}

class PytestRunner:
    @staticmethod
    def run(test_code: str) -> Dict[str, Any]:
        with tempfile.NamedTemporaryFile(mode='w', suffix='.py', delete=False, encoding='utf-8') as temp_file:
            temp_file.write(test_code)
            temp_path = temp_file.name

        try:
            # Run pytest
            # Capture output as bytes to safely handle encoding issues
            result = subprocess.run(
                ['pytest', temp_path],
                capture_output=True,
                timeout=30
            )
            
            return {
                "stdout": result.stdout.decode('utf-8', errors='replace'),
                "stderr": result.stderr.decode('utf-8', errors='replace'),
                "exit_code": result.returncode,
                "passed": result.returncode == 0
            }
        except subprocess.TimeoutExpired:
            return {"error": "Test execution timed out."}
        except FileNotFoundError:
             return {"error": "pytest not found in PATH."}
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)

# JUnit 4 jars bundled with the extension; override with JUNIT_CLASSPATH.
_BUNDLED_JUNIT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "extension", "lib"))


def _junit_classpath() -> str:
    explicit = os.environ.get("JUNIT_CLASSPATH")
    if explicit:
        return explicit
    entries = []
    if os.path.isdir(_BUNDLED_JUNIT_DIR):
        entries = [os.path.join(_BUNDLED_JUNIT_DIR, f) for f in sorted(os.listdir(_BUNDLED_JUNIT_DIR)) if f.endswith(".jar")]
    if os.environ.get("CLASSPATH"):
        entries.append(os.environ["CLASSPATH"])
    return os.pathsep.join(entries)


def _write_java(root: str, code: str, fallback_name: str):
    """Write a Java file under its package folders. Returns (file path, fully qualified class name)."""
    package = re.search(r'^\s*package\s+([\w.]+)\s*;', code, re.MULTILINE)
    public_class = re.search(r'public\s+(?:final\s+|abstract\s+)*class\s+(\w+)', code)
    any_class = re.search(r'\bclass\s+(\w+)', code)
    name = (public_class or any_class).group(1) if (public_class or any_class) else fallback_name
    folder = os.path.join(root, *package.group(1).split(".")) if package else root
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{name}.java")
    with open(path, 'w', encoding='utf-8') as f:
        f.write(code)
    return path, (f"{package.group(1)}.{name}" if package else name)


class JUnitRunner:
    @staticmethod
    def run(test_code: str, source_code: str = None) -> Dict[str, Any]:
        if not re.search(r'\bclass\s+\w+', test_code):
            return {"error": "Could not find class name in Java test code."}

        with tempfile.TemporaryDirectory() as temp_dir:
            files = []
            if source_code and re.search(r'\bclass\s+\w+', source_code):
                files.append(_write_java(temp_dir, source_code, "Source")[0])
            test_path, test_class = _write_java(temp_dir, test_code, "GeneratedTest")
            files.append(test_path)

            classes_dir = os.path.join(temp_dir, "classes")
            os.makedirs(classes_dir)
            junit_cp = _junit_classpath()

            try:
                compile_proc = subprocess.run(
                    ['javac', '-encoding', 'UTF-8', '-d', classes_dir, '-cp', junit_cp or ".", *files],
                    capture_output=True, timeout=60)
            except FileNotFoundError:
                return {"error": "javac not found in PATH. Install a JDK to run Java tests."}
            except subprocess.TimeoutExpired:
                return {"error": "Compilation timed out."}

            if compile_proc.returncode != 0:
                return {
                    "error": "Compilation Failed",
                    "stdout": compile_proc.stdout.decode('utf-8', errors='replace'),
                    "stderr": compile_proc.stderr.decode('utf-8', errors='replace')
                }

            run_cp = os.pathsep.join(p for p in [classes_dir, junit_cp] if p)
            try:
                run_proc = subprocess.run(['java', '-cp', run_cp, 'org.junit.runner.JUnitCore', test_class],
                                          capture_output=True, timeout=30)
            except subprocess.TimeoutExpired:
                return {"error": "Test execution timed out."}
            except FileNotFoundError:
                return {"error": "java not found in PATH."}

            stdout_str = run_proc.stdout.decode('utf-8', errors='replace')
            stderr_str = run_proc.stderr.decode('utf-8', errors='replace')
            return {
                "stdout": stdout_str,
                "stderr": stderr_str,
                "exit_code": run_proc.returncode,
                "passed": run_proc.returncode == 0 and "FAILURES!!!" not in stdout_str
            }
