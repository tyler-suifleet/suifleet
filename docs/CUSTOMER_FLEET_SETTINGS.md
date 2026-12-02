# Choose device reporting settings

Balance update responsiveness, report frequency and storage retention against estimated network costs.

## Prerequisites

- A connected account that manages your device funds, on the correct network.
- Funds for your devices, added in **Billing** → **Funds for your devices**.
- A rough idea of your fleet's workload.

Cost estimates help you plan. Actual charges depend on network prices at the time.

## Steps

1. Open **Settings**. **Device reporting** opens first. Review the saved values and estimate inputs.
2. Choose update checks and health reports. **More reporting options** holds checks during updates, log archives and shared retention; **Data retention** sets storage periods per type of device data. Each option shows a per-device and fleet-wide estimate.
3. Review the new values and the wallet fee, then save. Saving does not buy a plan or add funds. If your funds look too low, **Save anyway** saves the settings without adding funds.
4. Refresh to confirm the saved settings, then let devices pick them up at their next check. A device's local configuration can make checks slower than the fleet setting, never faster.
5. Watch actual usage in **Billing** → **Funds for your devices** (or select **Device funds on Billing**) and adjust as needed.

## Expected result

The console shows the saved settings after the transaction succeeds. Devices apply them at their next check. Retention is stored in whole Walrus epochs, rounded up. Epoch length differs by network.

## Recovery and limits

Options that exceed the network's epoch limit are disabled. If prices or settings fail to load, retry instead of saving a guessed value. Older clients or manifests without settings support keep their local behavior. A provider outage does not erase applied settings; check logs and the current on-chain state before saving again.

## Technical reference

For implementation details, see [the device reporting settings reference](FLEET_SETTINGS.md).
