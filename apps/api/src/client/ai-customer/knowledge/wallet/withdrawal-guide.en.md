---
title: Withdrawal Guide
domain: wallet
docId: withdrawal-guide
owner: ai-customer
effectiveDate: 2026-12-18
truthType: policy
keywords: [withdraw, withdrawal, cash out, withdraw money, payout, fee,提现, 取款, 手续费]
locale: en
contentType: how-to
priority: P1
---

# Withdrawal Guide

## Withdrawal Methods

Withdrawal methods are the active withdrawal channels currently configured in JoyMini. The channel list, availability, minimum and maximum amount, fee rate, and fixed fee are shown in the App under **Wallet → Withdraw** before you confirm. Methods and fees can change, so always rely on the App display for the latest values.

## Withdrawal Fee and Actual Payout

Each withdrawal channel has its own fee rate and fixed fee. The fee and actual payout are calculated as:

- `Fee = Withdrawal Amount × Fee Rate + Fixed Fee`
- `Actual Payout = Withdrawal Amount − Fee`

Review the fee and actual payout shown in the App before confirming. A withdrawal cannot be submitted if the amount is outside the selected channel's displayed range or if the actual payout after fees is zero or less.

## Withdrawal Requirements

Before a withdrawal can be requested:

- Your latest KYC verification status must be **Approved**. If it is not approved yet, see [KYC Guide](../kyc/kyc-guide.en.md).
- Your available wallet balance must cover the requested amount.
- The selected channel must be an active withdrawal channel and the amount must be within its displayed minimum and maximum.
- Complete the OTP step when prompted by the App or the confirmation flow. If you do not receive an OTP, wait for the resend cooldown shown in the App before requesting another one.

## How to Withdraw

1. Go to **Wallet → Withdraw**.
2. Select an available withdrawal method shown in the App.
3. Enter the amount to withdraw and review the fee and actual payout displayed.
4. Confirm the request and complete OTP verification if prompted.
5. Track the request in **Wallet → Transactions**.

## Withdrawal Status

The status shown in the App reflects the latest processing state:

- **Pending audit**: the request has been submitted and is waiting for review or processing.
- **Approved**: the request has been reviewed and accepted.
- **Processing**: the payout is being sent to the payout provider.
- **Success**: the payout has been completed.
- **Rejected / Failed**: the request was not completed. Check the details in the App or contact support.

Arrival time depends on the selected channel and its provider. There is no fixed arrival time promised; check the status in the App.

## Common Issues

- Insufficient balance, amount outside the channel limits, KYC not approved, or OTP not received — see [Wallet Troubleshooting](wallet-troubleshooting.en.md).

## Important Notes

- Never share your password, PIN, or OTP outside the App.
- For suspicious activity, contact support immediately.
