package com.shop;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import java.util.Objects;

/**
 * Prices a shopping cart at checkout: bulk and loyalty discounts, coupon codes,
 * shipping and VAT.
 *
 * <p>Demo for IntelliTesting. Select {@link #calculateTotal} and generate tests,
 * then do it again with {@code checkout-spec.md} attached as the specification.
 * The code has one bug that only the specification reveals.
 */
public class CheckoutCalculator {

    public enum Tier { REGULAR, SILVER, GOLD }

    public static final class Item {
        final String sku;
        final BigDecimal unitPrice;
        final int quantity;

        public Item(String sku, String unitPrice, int quantity) {
            this.sku = Objects.requireNonNull(sku, "sku");
            this.unitPrice = new BigDecimal(unitPrice);
            this.quantity = quantity;
        }
    }

    static final BigDecimal BULK_DISCOUNT = new BigDecimal("0.10");
    static final int BULK_QUANTITY = 10;
    static final BigDecimal SHIPPING_FEE = new BigDecimal("4.99");
    static final BigDecimal FREE_SHIPPING_FROM = new BigDecimal("50.00");
    static final BigDecimal VAT_RATE = new BigDecimal("0.25");
    static final BigDecimal SAVE10_AMOUNT = new BigDecimal("10.00");
    static final BigDecimal SAVE10_MINIMUM = new BigDecimal("50.00");

    /**
     * Returns the amount the customer pays, rounded half-up to two decimals.
     *
     * @param items  the cart; must not be empty
     * @param tier   the customer's loyalty tier
     * @param coupon a coupon code, or {@code null} for none
     * @throws IllegalArgumentException for an empty cart, a bad line or an unknown coupon
     */
    public static BigDecimal calculateTotal(List<Item> items, Tier tier, String coupon) {
        if (items == null || items.isEmpty()) {
            throw new IllegalArgumentException("Cart is empty");
        }

        BigDecimal goods = BigDecimal.ZERO;
        for (Item item : items) {
            if (item.quantity <= 0) {
                throw new IllegalArgumentException("Quantity must be positive: " + item.sku);
            }
            if (item.unitPrice.signum() < 0) {
                throw new IllegalArgumentException("Price must not be negative: " + item.sku);
            }
            BigDecimal line = item.unitPrice.multiply(BigDecimal.valueOf(item.quantity));
            if (item.quantity >= BULK_QUANTITY) {
                line = line.subtract(line.multiply(BULK_DISCOUNT));
            }
            goods = goods.add(line);
        }

        goods = goods.subtract(goods.multiply(tierDiscount(tier)));

        BigDecimal shipping = goods.compareTo(FREE_SHIPPING_FROM) > 0 ? BigDecimal.ZERO : SHIPPING_FEE;

        if (coupon != null) {
            switch (coupon.trim().toUpperCase()) {
                case "SAVE10":
                    if (goods.compareTo(SAVE10_MINIMUM) >= 0) {
                        goods = goods.subtract(SAVE10_AMOUNT).max(BigDecimal.ZERO);
                    }
                    break;
                case "FREESHIP":
                    shipping = BigDecimal.ZERO;
                    break;
                default:
                    throw new IllegalArgumentException("Unknown coupon: " + coupon);
            }
        }

        BigDecimal vat = goods.multiply(VAT_RATE);
        return goods.add(vat).add(shipping).setScale(2, RoundingMode.HALF_UP);
    }

    static BigDecimal tierDiscount(Tier tier) {
        switch (tier == null ? Tier.REGULAR : tier) {
            case SILVER: return new BigDecimal("0.05");
            case GOLD:   return new BigDecimal("0.10");
            default:     return BigDecimal.ZERO;
        }
    }
}
