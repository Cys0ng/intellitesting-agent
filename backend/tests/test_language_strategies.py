import pytest

from core.languages.factory import LanguageFactory
from core.languages.java_strategy import JavaStrategy
from core.languages.python_strategy import PythonStrategy


def test_factory_returns_strategy_per_language():
    assert isinstance(LanguageFactory.get_strategy("java"), JavaStrategy)
    assert isinstance(LanguageFactory.get_strategy("Python"), PythonStrategy)


def test_factory_rejects_unknown_language():
    with pytest.raises(ValueError):
        LanguageFactory.get_strategy("cobol")


def test_java_analysis_extracts_package_class_and_methods():
    code = """
    package com.example.bank;

    public class LoanProcessor {
        public boolean approveLoan(int balance, int score) { return true; }
        private int riskScore(int score) { return score; }
    }
    """
    result = JavaStrategy().analyze_code(code)
    assert result["package"] == "com.example.bank"
    assert result["classes"] == ["LoanProcessor"]
    assert {"approveLoan", "riskScore"} <= set(result["methods"])


def test_python_analysis_extracts_functions_classes_and_imports():
    code = "import os\nfrom math import sqrt\n\nclass Shape:\n    def area(self):\n        return 0\n\ndef helper():\n    pass\n"
    result = PythonStrategy().analyze_code(code)
    assert result["classes"] == ["Shape"]
    assert set(result["functions"]) == {"area", "helper"}
    assert set(result["imports"]) == {"os", "math"}


def test_python_analysis_reports_syntax_errors():
    assert "error" in PythonStrategy().analyze_code("def broken(:\n")


@pytest.mark.parametrize(
    "source, expected",
    [
        ("src/main/java/com/acme/Calc.java", "src/test/java/com/acme/CalcTest.java"),
        ("app/src/main/Util.java", "app/src/test/UtilTest.java"),
        ("Calc.java", "CalcTest.java"),
        ("examples/java/Calc.java", "examples/java/CalcTest.java"),
        (None, "src/test/java/TestGenerated.java"),
    ],
)
def test_java_suggested_test_path(source, expected):
    assert JavaStrategy().get_suggested_test_path(source) == expected


@pytest.mark.parametrize(
    "source, expected",
    [
        ("src/pkg/calc.py", "tests/pkg/test_calc.py"),
        ("calc.py", "tests/test_calc.py"),
        (None, "tests/test_generated.py"),
    ],
)
def test_python_suggested_test_path(source, expected):
    assert PythonStrategy().get_suggested_test_path(source) == expected
