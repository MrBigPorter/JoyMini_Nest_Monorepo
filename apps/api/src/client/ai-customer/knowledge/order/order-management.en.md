---
title: Order Management
domain: order
docId: order-management
keywords: [order, order status, cancel order, track order, modify order, refund status,订单, 取消]
locale: en
contentType: how-to
priority: P0
owner: ai-customer
effectiveDate: 2026-12-18
truthType: policy
---

# Order Management

This page describes the order statuses and actions currently available in JoyMini. What you see for your own order in **My Orders** is the source of truth.

## Order Statuses

| Status | Meaning |
|:-------|:--------|
| Pending | Order created, payment not completed |
| Processing | Payment is being processed |
| Paid | Payment confirmed; order is paid |
| Waiting for Group | Paid group order waiting for the group to form |
| Ready to Ship | Order is ready for shipment |
| Shipped | Order has been shipped |
| Completed | Order has been marked completed by the platform |
| Cancelled | Order was cancelled |
| Refunded | Order was marked refunded after a refund was approved |

Order status and refund status are separate. Refund status uses these values:

| Refund Status | Meaning |
|:--------------|:--------|
| No refund | No refund requested |
| Refunding | Refund requested and waiting for review |
| Refunded | Refund approved and completed |
| Refund failed | Refund request was rejected |

## Cancelling an Order

The App currently does not provide a self-service cancel button or order-cancellation endpoint. To ask about cancelling an order, contact support with your order number. Whether an order can be cancelled depends on its current status and will be handled by support.

Group orders that fail or expire are cancelled automatically by the system, and their paid unrefunded orders are refunded as part of that process.

## Order Progress and Delivery Details

Check **My Orders** in the App for your order's current status and available details. The order list and order detail pages show the order number, product and quantity, amounts (original, discount, coupon, coin and final amount), order status, payment status, refund status and related wallet transactions when available.

Order tracking fields are not returned by the order query tools. If you need delivery details, check the App or contact support with your order number.

## Completing an Order and Confirming Receipt

There is no customer action to confirm receipt and no fixed-day auto-completion promise. An order shows **Completed** only when it has been marked completed by the platform. If you are unsure about your order's status, check **My Orders** or contact support.

## Reviews and Feedback

The App currently does not provide an order review feature. To share feedback about an order or product, contact support with your order number.

## Order Issues

| Issue | What to Do |
|:------|:-----------|
| Wrong item received | Take photos of the item and package, then contact support with your order number |
| Missing item | Take photos of the package and contents, then contact support with your order number |
| Damaged item | Keep the item and packaging, take photos, then contact support with your order number |
| Order status not updating | Check **My Orders** again; if it still looks wrong, contact support with your order number |
| Charged incorrectly | Check the order detail amounts and payment record, then contact support with your order number and payment reference |
| Want to cancel | Contact support with your order number; there is no self-service cancel action |

See [Refund Policy](refund-policy.en.md) for refund eligibility and review outcomes, and [Order Troubleshooting](order-troubleshooting.en.md) for common issues.
