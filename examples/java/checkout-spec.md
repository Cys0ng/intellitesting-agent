# Checkout pricing rules

Paste this into IntelliTesting's specification panel when generating tests for
`CheckoutCalculator.calculateTotal`.

1. An empty or null cart is rejected with `IllegalArgumentException`.
2. Every line needs a quantity of at least 1 and a price of 0 or more; otherwise
   the cart is rejected with `IllegalArgumentException`.
3. A line with a quantity of 10 or more gets 10% off that line.
4. Loyalty tiers take a further discount off all goods: SILVER 5%, GOLD 10%.
   A null tier counts as REGULAR (no discount).
5. Shipping costs 4.99. Shipping is free when the goods, after discounts, come to
   50.00 or more.
6. Coupons (case-insensitive, surrounding spaces ignored):
   - `SAVE10` takes 10.00 off the goods when the goods, after discounts, come to
     50.00 or more; otherwise it does nothing. It never takes the goods below 0.
   - `FREESHIP` makes shipping free.
   - Any other code is rejected with `IllegalArgumentException`.
7. Free shipping is decided before coupons are applied.
8. VAT of 25% is charged on the goods after all discounts, never on shipping.
9. The total is goods + VAT + shipping, rounded half-up to 2 decimals.
