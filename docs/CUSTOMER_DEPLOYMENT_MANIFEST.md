# Use connection settings safely

The console's network manifest tells a device which chain and contract deployment to use. It contains public identifiers only, never device secrets.

## Prerequisites

- Access to your fleet's console on the correct network.
- A compatible device client.
- Confirmation from your operator that the connection settings come from them before you install new ones.

## Steps

1. In device setup, expand **Manual setup for device integrators** if needed and select **Download connection settings**. The file is named `deployment.json`.
2. Install it at `/etc/suifleet/deployment.json`. On Linux, use owner root, group `suifleet` and mode 0640. Do not edit the IDs by hand.
3. Reference it as `manifest_path = "deployment.json"` in the `[sui]` section of `config.toml` and in `signer.toml` (Linux).
4. Complete [the Device/DeviceCap ID handoff](INSTALL_DEVICE_CLIENT.md#register-by-address). The connection settings download does not include those IDs.
5. Run `sudo suifleet --check-config /etc/suifleet/config.toml` before normal operation.

## Expected result

The client verifies the chain identity, supported protocol and client range, package and shared-object identities. A successful check prints `Verified deployment configuration`.

## Recovery and limits

If verification fails, get the current manifest and a compatible client from your operator. Preserve keys and journals. Never replace all type origins with the latest package ID: existing types keep the origin of the package that introduced them. Older package versions remain callable. A new manifest does not disable them or migrate objects.

## Technical reference

For implementation details, see [Deployment manifest](DEPLOYMENT_MANIFEST.md).
