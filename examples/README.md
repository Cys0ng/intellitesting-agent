# Examples

## Try it: `java/CheckoutCalculator.java`

A small checkout pricing method with bulk and loyalty discounts, coupon codes, shipping and VAT. It is the quickest
way to see what IntelliTesting does:

1. Open `CheckoutCalculator.java`, select `calculateTotal` and click the beaker icon. The agent writes and runs
   tests based on the code alone, and they pass.
2. Run it again with [`java/checkout-spec.md`](java/checkout-spec.md) pasted into the specification panel. Now the
   tests check the business rules instead of the code, and one of them fails: the code charges shipping on an
   order of exactly 50.00, while the rules say shipping is free from 50.00.

The bug is planted on purpose. It is the kind a specification catches and code-derived tests miss.

## Benchmark: `java/Problem10.java`

A Java port of **Problem10** from the SV-COMP RERS 2012 benchmark: a finite state machine with roughly 60
error-triggering branches, used to evaluate how much of the branch space IntelliTesting's generated tests can reach.
`java/Problem10Test.java` is the test suite produced during that evaluation.
