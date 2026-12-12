import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { junit4Failures, parseResults, pytestFailures } from '../results';

const junitOut = [
    'JUnit version 4.13.2',
    '..E.E',
    'Time: 0.012',
    'There were 2 failures:',
    '1) testDivideByZero(com.acme.CalcTest)',
    'java.lang.AssertionError: expected:<0> but was:<1>',
    '\tat org.junit.Assert.fail(Assert.java:89)',
    '\tat org.junit.Assert.failNotEquals(Assert.java:835)',
    '\tat org.junit.Assert.assertEquals(Assert.java:647)',
    '\tat com.acme.CalcTest.testDivideByZero(CalcTest.java:20)',
    '2) testNegative(com.acme.CalcTest)',
    'java.lang.NullPointerException',
    '',
    'FAILURES!!!',
    'Tests run: 3,  Failures: 2',
].join('\n');

test('junit4Failures reads each failing test and keeps the first frames', () => {
    const f = junit4Failures(junitOut);
    assert.deepEqual([...f.keys()], ['testDivideByZero', 'testNegative']);
    assert.match(f.get('testDivideByZero')!, /expected:<0> but was:<1>/);
    assert.equal((f.get('testDivideByZero')!.match(/\tat /g) ?? []).length, 3);
});

test('parseResults marks failing JUnit tests as fail and the rest as pass', () => {
    const r = parseResults('java', ['testAdd', 'testDivideByZero', 'testNegative'], junitOut, '', false);
    assert.equal(r.testAdd.status, 'pass');
    assert.equal(r.testDivideByZero.status, 'fail');
    assert.equal(r.testNegative.status, 'fail');
});

test('a compile error makes every test an error', () => {
    const r = parseResults('java', ['a', 'b'], '', 'CalcTest.java:5: error: cannot find symbol', false);
    assert.equal(r.a.status, 'error');
    assert.equal(r.b.status, 'error');
    assert.match(r.a.message!, /cannot find symbol/);
});

test('pytestFailures reads the short summary, with and without a class', () => {
    const out = [
        'FAILED test_calc.py::test_divide - ZeroDivisionError: division by zero',
        'FAILED test_calc.py::TestCalc::test_neg[minus-one] - assert -1 == 1',
        '2 failed, 1 passed in 0.03s',
    ].join('\n');
    const f = pytestFailures(out);
    assert.equal(f.get('test_divide'), 'ZeroDivisionError: division by zero');
    assert.equal(f.get('test_neg'), 'assert -1 == 1');
    const r = parseResults('python', ['test_add', 'test_divide'], out, '', false);
    assert.equal(r.test_add.status, 'pass');
    assert.equal(r.test_divide.status, 'fail');
});

test('all tests pass when the run passed', () => {
    const r = parseResults('python', ['test_a'], '1 passed in 0.01s', '', true);
    assert.equal(r.test_a.status, 'pass');
});
