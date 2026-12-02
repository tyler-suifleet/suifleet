# Fund and monitor device and storage budgets

Prepay device transactions and storage within limits you set. A deposit does not raise device quotas.

## Prerequisites

- A connected budget owner account on the correct network.
- SUI for transactions, or another funding source your deployment supports.
- For storage: a configured fleet-storage package and WAL pool capacity. Not every deployment includes storage funding.

## Steps

1. Open **Billing** and find **Funds for your devices**. Review the workload estimate, enter **Amount to add (SUI)** and select **Add funds**. The first deposit creates the device operating budget when needed. Check the account, network, amount and fee in your wallet.
2. Enroll only the devices you intend to fund, with explicit float and reserve limits. Ongoing report gas is separate from the one-time sponsorship used for claim enrollment.
3. Give the daemon and signer the correct budget settings, as described in the technical reference. If you combine reporting and gas support, both must point to the same device operating budget.
4. Open **Spending limits and per-device balances** to review balance, runway, per-device usage and low or paused alerts. Refill or reclaim reserves as needed. If a batch enrollment only partly completes, refresh before you resume.
5. If storage is configured, open **Storage funds** under **Funds for your devices**. Review live capacity, expiry and cost, then fund WAL and refill the pool. Monitor storage separately from SUI report gas.

## Expected result

Confirmed deposits and enrollments appear after you refresh. Authorized devices draw only within the contract limits you configured. Storage use stays subject to quota and expiry.

## Recovery and limits

For an empty reserve, paused budget or expired pool, fix that condition instead of redeploying. An estimate or a submitted digest is not proof of payment; check that the transaction succeeded. You can withdraw only unallocated funds. Pause, resume and removal each have different effects. Never publish credentials or fund an account you have not verified.

## Technical reference

For implementation details, see [Device and storage budget reference](FLEET_BUDGET.md).
