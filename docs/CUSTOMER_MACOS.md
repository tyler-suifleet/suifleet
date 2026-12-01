# Install on macOS

Install the SuiFleet client as a native LaunchDaemon on macOS 15 on Apple silicon.

## Prerequisites

You need administrative access, either a SuiFleet source checkout with Rust 1.94.0 or a verified release bundle from your operator, and the connection settings for your fleet. macOS reads its software key directly; it does not use the Linux signing service.

## Steps

1. From the source checkout, build and install:

```sh
cargo build --locked --release --manifest-path suifleet-edge/Cargo.toml
sudo suifleet-edge/packaging/macos/install.sh suifleet-edge/target/release/suifleet
```

2. Save the public address printed by the installer and [register or enroll](INSTALL_DEVICE_CLIENT.md#register-by-address). The installer creates `_suifleet` and a unique local key, but writes no fleet configuration and starts nothing.
3. Download connection settings in the console and install `deployment.json` and `config.toml`, root-owned mode 0644. Use the actual Device/DeviceCap IDs. Under `[device]`, set `keypair_path = "/etc/suifleet/device.key"` instead of Linux `[device.signer]`.
4. Check configuration, then start:

```sh
sudo suifleet --check-config /etc/suifleet/config.toml
sudo launchctl bootstrap system /Library/LaunchDaemons/org.suifleet.daemon.plist
launchctl print system/org.suifleet.daemon
```

## Expected result

The LaunchDaemon runs and sends authenticated reports for the registered device. Logs are in `/var/log/suifleet/daemon.log`.

## Recovery and limits

Check launchd state, logs, IDs and funding before you retry. Keep the device key and state. Linux systemd and cgroup isolation and the privileged platform helpers do not apply on macOS; see the technical reference for native containment and unsupported APIs. The macOS client stores a software key, not a hardware-protected key.

## Technical reference

For implementation details, see [the macOS runtime reference](MACOS_RUNTIME.md).
