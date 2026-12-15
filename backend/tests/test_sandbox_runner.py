import shutil

import pytest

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


SOURCE = """package com.shop;
public class Pricing {
    public static int twice(int x) { return 2 * x; }
}
"""

TEST_HEADER = """package com.shop;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
public class PricingTest {
"""


@pytest.mark.skipif(shutil.which("javac") is None, reason="needs a JDK")
def test_java_test_compiles_against_packaged_source_with_bundled_junit():
    test = TEST_HEADER + "    @Test public void doubles() { assertEquals(4, Pricing.twice(2)); }\n}\n"
    result = TestRunner.run_test("java", test, source_code=SOURCE)
    assert result.get("passed") is True, result


@pytest.mark.skipif(shutil.which("javac") is None, reason="needs a JDK")
def test_failing_java_test_is_reported_as_failed():
    test = TEST_HEADER + "    @Test public void wrong() { assertEquals(5, Pricing.twice(2)); }\n}\n"
    result = TestRunner.run_test("java", test, source_code=SOURCE)
    assert result["passed"] is False
    assert "FAILURES!!!" in result["stdout"]
