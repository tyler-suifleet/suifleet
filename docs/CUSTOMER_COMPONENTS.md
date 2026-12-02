# Publish and deploy components

Use versioned components to distribute authenticated software for a specific operating system and architecture.

## Prerequisites

- A connected publishing account with network and storage funds.
- At least one installed, registered target device.
- The artifact you want to ship, with explicit lifecycle behavior.

For confidential delivery, first create an [access policy](CUSTOMER_ACCESS_POLICIES.md) and configure verified key servers.

## Steps

1. Open **Software** and select **Publish version** (or **Publish your first version** if the library is empty). If prompted, complete **Set up publishing** to create your publisher catalog. Enter the component name, version and platform manifests for your targets. A device uses the first manifest entry that matches its OS and architecture.
2. Review the artifact and recipe. Enable recipe commands only on devices you want to run those commands. A recipe with neither install nor run hands the artifact to the device's configured platform updater.
3. For proprietary content, choose confidential delivery and select its policy. Public delivery requires an explicit acknowledgement. Uploads use storage even if a later wallet step fails.
4. Approve the version registration. Wait for the transaction to succeed, then refresh the component before you deploy it.
5. Select **Deploy this version** in **Software**, or open **Updates**, select **New update** and choose a version. Select your targets and review the rollout options before approving. For a managed library, choose desired versions deliberately. A new upload is not deployed automatically.
6. In **Update history**, check each target's authenticated receipt and application readiness. Expand the rollout gradually after the first harmless test succeeds.

## Expected result

The version appears in the catalog and cannot be changed. Eligible devices select the matching manifest, authenticate the recipe and artifact digests, then report their command and lifecycle result.

## Recovery and limits

If no manifest matches a device, publish a corrected version. Versions are immutable. For download, policy or digest failures, fix the cause before you deploy again. If you are unsure whether a submission went through, refresh before retrying to avoid duplicates. An Applied receipt reports the command and readiness result; it does not confirm a healthy OS boot. Your platform installer handles reboot and firmware rollback.

## Technical reference

For implementation details, see [Component catalog](COMPONENT_CATALOG.md).
