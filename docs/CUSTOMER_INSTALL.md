# Install the SuiFleet device client

Choose an installation path, connect a device and send a harmless first application update. Registering a device does not install or start the client; you do both.

## Prerequisites

- An operator account with funds on your fleet's network.
- Administrative access to the target device.
- The SuiFleet client: add it to your Yocto image with the meta-suifleet layer, or build it from source.

Use the same network in the console and in the device configuration.

## Steps

1. Choose your platform in [device client setup](INSTALL_DEVICE_CLIENT.md#get-the-client): Yocto, macOS, Debian/Ubuntu or manual systemd Linux. If you receive a signed release bundle, verify it before you install it.
2. Generate the device identity on the target. Never include keys, enrollment credentials or journals in reusable images.
3. In the console, select **Download connection settings**. This saves `deployment.json`. It is not a complete device configuration.
4. [Register by address](INSTALL_DEVICE_CLIENT.md#register-by-address) or use [Enrollment](CUSTOMER_ENROLLMENT.md). Record the Device and DeviceCap IDs. Write the cap ID into `signer.toml` (Linux) and both IDs into `config.toml`.
5. Install `deployment.json` first, then `signer.toml` (Linux), then `config.toml` last. Run the configuration and service checks in the setup guide.
6. [Publish and deploy a component](CUSTOMER_COMPONENTS.md) for the device's OS and architecture. Start with harmless application content.

## Expected result

The configuration check prints `Verified deployment configuration`. The service runs and the console receives a report from the device. Check the deployment result in the console. A registration or a transaction digest on its own does not mean the update succeeded.

## Recovery and limits

If a device stays offline, check its network, manifest, IDs, signer and report funding before you retry. Preserve `/etc/suifleet/device.key` and `/var/lib/suifleet`. Your platform tools handle OS installation, reboot and firmware recovery.

## Technical reference

For implementation details, see [Device client installation](INSTALL.md).
