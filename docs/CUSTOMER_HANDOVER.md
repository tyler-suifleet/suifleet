# Transfer fleet ownership safely

Move your fleet's authority to a new account without sharing private keys. Creating a transfer request on its own moves nothing.

## Prerequisites

- Both account addresses, confirmed through a trusted channel, on the same network.
- The current network manifest.
- A complete inventory of what you are handing over: device caps, groups, retained native records, catalog, access policies, device funds and storage, and external credentials.

Some of these need separate replacement or rotation. A transfer is not one atomic move of everything.

## Steps

1. As the current administrator, open **Settings** → **Advanced** → **Transfer fleet ownership**. Under **Choose what to transfer**, enter the **New administrator’s account address** and select the checkboxes under **Resources you manage**. Review the selection with the recipient before signing.
2. If a resource you own is missing from the list, open **Advanced: specify additional resources** and enter typed JSON in **Additional resource list**, using real object IDs. Kind `0` transfers a DeviceOwnerCap; `1` changes a DeviceGroup administrator; `2` changes the creator of a native deployment, rollout or control record. Do not enter catalog-bound records as kind 2, and do not include shared registries or package upgrade authority. Do not repeat resources you already selected.
3. Select **Create transfer request**. The request expires after 24 hours. After it is confirmed, share the displayed transfer reference and the agreed inventory through a trusted channel.
4. The recipient connects their account, opens **Settings** → **Advanced** → **Transfer fleet ownership**, enters the **Transfer reference** and selects **Review transfer**. They check the source, recipient, inventory and expiry, then select **Accept as new administrator**. Multisig accounts sign with their usual threshold workflow.
5. The current administrator opens the same reference with **Review transfer** and selects **Transfer next N resources**, where N is the pending batch size (up to 16). If interrupted, refresh, check **Completed** and **Pending** progress, and submit only pending entries. Large fleets take several sessions.
6. The recipient confirms ownership, group membership and desired state, and checks that the old account is now rejected. They then complete catalog, credential, storage and device funds changes and send a harmless test update.
7. Either administrator selects **Finish transfer** once every on-chain step is complete. Track external credential changes in your own cutover checklist.

## Expected result

All on-chain transfer steps complete and the recipient confirms they hold the expected authority. No administrator secret is sent to devices or to the recipient.

## Recovery and limits

If the manifest does not support ownership transfer, ask the publisher for a compatible release. Do not guess type origins. Stop if inventory is missing or ownership looks unexpected. Confirmed batches stay completed after an interruption; do not submit them again in a new session. Finishing a transfer does not move external credentials, such as provider accounts; handle those separately.

## Technical reference

For implementation details, see [Fleet administration transfer](FLEET_HANDOVER.md).
