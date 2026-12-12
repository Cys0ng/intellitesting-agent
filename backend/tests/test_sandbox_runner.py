from core.test_runner import TestRunner


def test_passing_pytest_suite_is_reported_as_passed():
    result = TestRunner.run_test("python", "def test_ok():\n    assert 1 + 1 == 2\n")
    assert result["passed"] is True
    assert result["exit_code"] == 0


def test_failing_pytest_suite_is_reported_as_failed():
    result = TestRunner.run_test("python", "def test_bad():\n    assert 1 + 1 == 3\n")
    assert result["passed"] is False
    assert "assert" in result["stdout"]


def test_unsupported_language_returns_error():
    assert "error" in TestRunner.run_test("ruby", "")
