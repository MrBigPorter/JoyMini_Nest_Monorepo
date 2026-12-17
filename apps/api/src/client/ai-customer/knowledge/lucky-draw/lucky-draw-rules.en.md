---
title: Lucky Draw Rules
domain: lucky-draw
docId: lucky-draw-rules
keywords: [lucky draw, lucky draw ticket, prize, draw, group buy winner, 抽奖, 抽奖券, 拼团开奖]
locale: en
contentType: policy
priority: P0
owner: ai-customer
effectiveDate: 2026-12-18
truthType: policy
---

# Lucky Draw Rules

> Policy owner: **ai-customer** · Effective date: **2026-12-18**. Active lucky draw activities, prize pools, ticket status, and draw results are controlled by the platform configuration and shown in the App or returned by the lucky draw tools. This document describes the stable flow and does not list live odds, prize values, stock, or activity dates.

JoyMini has **two separate lucky draw flows**:

1. **Post-order lucky draw tickets** — you receive a free ticket from an eligible order and use that ticket to draw a prize.
2. **Group purchase winner selection** — when a group purchase succeeds, one winner is selected among the group's human members.

## 1. Post-Order Lucky Draw Tickets

### How You Get Tickets

- Lucky draw tickets are issued **free** with eligible orders. Tickets are **not sold**, there is no ticket price, and you do not pay to enter a draw.
- **Solo purchase:** when a solo order is placed, the system issues **one ticket for that order** if an enabled lucky draw activity matches the purchased product (or applies platform-wide).
- **Group purchase:** after a group succeeds, the system issues one ticket for each **human member who has an order** in that group, when an enabled activity matches the product (or applies platform-wide).
- An activity only applies when it is **enabled**, the current time is inside its configured start/end window (when dates are set), and it is bound to the purchased product or to all products.
- **One order can receive at most one ticket per activity.** Duplicate issuance for the same order and activity is prevented.
- If no enabled activity matches, no ticket is issued. Ticket issuance is secondary to the order flow; an issuance failure does not change the order result.
- Your ticket list shows fields such as activity title, activity end time (if set), associated order, used status, used time, expiration time (if shown), created time, and the draw result once used.

### How to Draw

- Open your tickets in the App or ask the assistant to show your tickets; the assistant uses the real ticket list from the system.
- **Each ticket can be used once.** A draw consumes exactly one ticket.
- Only the owner of a ticket can use it. If a ticket is already used, the draw fails with an "already used" result; if the ticket does not exist or belongs to another user, the draw fails with "not found". Concurrent attempts cannot use the same ticket twice.
- The prize pool and each prize's chance/stock are configured per activity. Prize types are:
  - **1 — Coupon:** issued to your account coupons.
  - **2 — Coins:** credited to your in-app coin balance.
  - **3 — Cash (wallet balance):** credited to your wallet balance.
  - **4 — Thanks for participating:** no prize.
- Rewards are issued automatically when the draw succeeds. Coupons, coins, and wallet credits appear in the corresponding account/wallet records, and a draw result record is saved with a snapshot of the selected prize.
- **Limited-stock fallback:** if a limited-stock prize has just run out when the draw is processed, or if issuing the selected prize fails, the system may record **Thanks for participating** instead (or keep the selected prize when no no-win prize is configured) and note the fallback in the result snapshot.
- If an activity has **no prizes configured**, the draw fails and the ticket is not consumed.
- If the ticket or activity shows an expiration or end time, use the ticket before the time shown in the App. The App and ticket list are the source for the ticket's current status.
- The assistant must not invent prize pools, probabilities, stock levels, prize amounts, or draw times. Show only data returned by the tools and the App.

### What This Flow Does Not Provide

- No ticket purchase, ticket price, or payment for tickets.
- No non-winner or unused-ticket refund (tickets are free and not paid for).
- No separate identity-verification tier, age, one-account-per-person, payment-method, employee/bot exclusion, or tax handling rule is applied by this flow.
- No fixed ticket sales period, fixed draw schedule, winner SMS notification promise, prize-claim deadline, unclaimed-prize redraw, or per-user ticket cap.
- No guarantee that every activity offers the same prize types or that a prize is always in stock.

## 2. Group Purchase Winner Selection

- This is separate from post-order lucky draw tickets. When a group purchase reaches the required number of members and succeeds, the group settlement selects **one winner** among the group's **human members who have an order** in that group (automated bot members are excluded).
- Each eligible member's chance is **weighted by the quantity/entries in their order** — for example, buying 3 entries gives 3 drawing tickets for that member. The system uses a cryptographically secure random selection.
- **Only one winner is selected per group, once.** Re-running settlement for the same group does not create a second winner.
- After selection:
  - The **winner's order** status becomes **Ready to Ship**.
  - The **other human members' orders** status becomes **Completed** (participation).
- Winner selection happens on **group success settlement**, not on a fixed public draw schedule.
- If the group fails or expires, its unrefunded paid orders are automatically cancelled and refunded. See [Order Management](../order/order-management.en.md) and [Refund Policy](../order/refund-policy.en.md).

## Still Have Questions?

See [Contact Support](../common/contact-support.en.md) or check the lucky draw activity and your tickets in the App.
