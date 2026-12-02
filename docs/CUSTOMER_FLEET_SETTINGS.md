# Choose fleet check and reporting settings

Balance update responsiveness, report frequency and storage retention against estimated network costs.

## Prerequisites

- A connected account that owns the device operating budget, on the correct network.
- A configured device operating budget.
- A rough idea of your fleet's workload.

Cost estimates help you plan. Actual charges depend on network prices at the time.

## Steps

1. Open **Fleet settings**. Review the saved values and estimate inputs.
2. Choose update checks, rollout fast checks, health reports, log archives and retention. Each option shows a per-device and fleet-wide estimate.
3. Review the new values and the wallet fee, then save. Saving does not buy a subscription or add funds to the budget.
4. Refresh to confirm the saved settings, then let devices pick them up at their next check. A device's local configuration can make checks slower than the fleet setting, never faster.
5. Watch actual usage on **Billing** under **Funds for your devices** and adjust as needed.

## Expected result

The console shows the saved settings after the transaction succeeds. Devices apply them at their next check. Retention is stored in whole Walrus epochs, rounded up. Epoch length differs by network.

## Recovery and limits

Options that exceed the network's epoch limit are disabled. If prices or settings fail to load, retry instead of saving a guessed value. Older clients or manifests without settings support keep their local behavior. A provider outage does not erase applied settings; check logs and the current on-chain state before saving again.

## Technical reference

For implementation details, see [Fleet settings](FLEET_SETTINGS.md).
