# Add and manage funds for your devices

Prepay device activity and storage within limits you set. These funds live in **Billing** → **Funds for your devices**. A deposit does not raise your plan's device limit.

## Prerequisites

- A connected account that manages your device funds, on the correct network.
- SUI for transactions, or another funding source your deployment supports.
- For storage: a configured fleet-storage package and WAL pool capacity. Not every deployment includes storage funding.

## Steps

1. Open **Billing** → **Funds for your devices** (Get started shows the same planner under **Add funds**). Under **Plan your device costs**, move the sliders for devices, months, health reports and log uploads; the estimate fills in **Amount to add (SUI)**. Select **Add funds**. Your first deposit sets up your device funds; later deposits add to them. Check the account, network, amount and fee in your wallet.
2. Enroll only the devices you intend to fund, with explicit float and reserve limits. Ongoing report gas is separate from the one-time sponsorship used for claim enrollment.
3. Give the daemon and signer the correct funding settings, as described in the technical reference. If you combine reporting and gas support, both must point to the same device funds.
4. Open **Spending limits and per-device balances** to review balance, per-device usage and low or paused alerts, change limits, and refill or reclaim reserves. If a batch enrollment only partly completes, refresh before you resume.
5. If storage is configured, use the **Storage funds** card. The first time, select **Create storage budget**. Review live capacity, expiry and cost, then add WAL with **Deposit WAL** or **Fund with SUI** and refill storage. Monitor storage separately from SUI report gas.

## Expected result

Confirmed deposits and enrollments appear after you refresh. Authorized devices draw only within the contract limits you configured. Storage use stays subject to quota and expiry.

## Recovery and limits

For an empty reserve, paused spending or expired storage, fix that condition instead of redeploying. An estimate or a submitted digest is not proof of payment; check that the transaction succeeded. You can withdraw only unallocated funds. Pause, resume and removal each have different effects. Never publish credentials or fund an account you have not verified.

## Technical reference

For implementation details, see [the device funds reference](FLEET_BUDGET.md).
