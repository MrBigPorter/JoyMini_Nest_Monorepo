---
title: Coupon Rules
domain: coupon
docId: coupon-rules
keywords: [coupon, discount, promo code, voucher, promo,优惠券, 折扣]
locale: en
contentType: policy
priority: P0
owner: ai-customer
effectiveDate: 2026-12-18
truthType: policy
---

# Coupon Rules

> Policy owner: **ai-customer** · Effective date: **2026-12-18**. For a specific order, coupon eligibility, the selected discount, and the final payable amount are determined at checkout or by checkout preview.

## Coupon Types

| Type | Description |
|:-----|:------------|
| Fixed-amount discount | Deducts a fixed amount from the eligible order amount. |
| Percentage discount | Deducts a percentage of the eligible order amount. If the coupon sets a maximum discount, the discount is capped at that amount. |

Coupons may also have a minimum spend requirement and a validity period. The terms that apply to your coupon are shown in **Account → My Vouchers**.

## How to Use a Coupon

1. Add items to your cart.
2. Go to **Checkout**.
3. Select an available coupon from your coupons for this order. Only one coupon can be used per checkout.
4. Checkout shows the applied discount and the final payable amount. Where checkout preview is available, it runs the same calculation without placing the order.

If you received a redeemable coupon code, redeem the code into your account first. Once redeemed, the coupon appears in **Account → My Vouchers** and can be selected at checkout.

## Stacking Rules

- At most one coupon can be used per checkout.
- Flash sale price and coupon are mutually exclusive; the option with the lower payable amount is chosen.
- When flash sale and coupon produce the same payable amount, flash sale is chosen and the coupon is kept unused.
- Coupons and coins are stackable: coins only offset the remaining payable amount after the selected flash sale or coupon.

The calculation order is: base price → the selected Flash Sale price or coupon → coins. Coins are applied only when the chosen payment method supports coins and the remaining payable amount is greater than zero. Eligibility, selection, and amounts shown at checkout or in checkout preview take precedence over general examples.

## Coupon Conditions

| Condition | Details |
|:----------|:--------|
| Minimum spend | The coupon applies only when the eligible order amount meets its minimum spend requirement (if any). |
| Valid period | The coupon must be used within its validity period; expired coupons cannot be applied. |
| Usage limit | Each issued coupon can be used once. |
| One coupon per checkout | At most one coupon can be applied to an order. |
| Flash Sale comparison | If both a Flash Sale price and a coupon are available, checkout applies the option with the lower payable amount. On a tie, Flash Sale is applied and the coupon stays unused. |
| Coins | When available, coins offset the remaining payable amount after the selected Flash Sale price or coupon. |

## Common Coupon Issues

| Issue | Possible reason |
|:------|:----------------|
| Coupon not found or unavailable | The coupon is not in your account, was already used, or belongs to a different account. |
| "Minimum spend not met" | The eligible order amount is below the coupon's minimum spend requirement. |
| "Expired" | The coupon is past its validity period. |
| "Already used" | The coupon has already been used. |
| Coupon not selected at checkout | A Flash Sale price gives the same or a lower payable amount, so Flash Sale is chosen and the coupon remains unused. |
| Flash Sale price not applied | The coupon gives a lower payable amount than the Flash Sale price, so the coupon is applied instead. |

## My Vouchers

- Your coupons are listed in **Account → My Vouchers**.
- Each voucher shows the discount, minimum spend, validity period, status, and applicable terms.
- Expired, used, or void coupons cannot be applied; check the status shown in My Vouchers.
- Unused coupons cannot be transferred to another account.

## Coupon Abuse Policy

- Coupons are intended for the account that received them and cannot be exchanged for cash.
- Claiming or using coupons through multiple accounts, fake accounts, or other fraudulent means may be handled under [Platform Rules](../common/platform-rules.en.md).
