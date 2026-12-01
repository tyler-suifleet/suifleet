# Configure the Linux signing service

Keep the device signing key away from the daemon and its component processes by using the packaged signing service.

## Prerequisites

- The shipped systemd units on a supported Linux kernel.
- Separate `suifleet` and `suifleet-signer` users.
- A verified network manifest and the device's registered DeviceCap ID.

The signing service is a process boundary. It is not a hardware keystore.

## Steps

1. Generate a unique device key on the device at runtime. Never copy it from another device or bake it into an image.
2. Install `deployment.json` first. Then create `/etc/suifleet/signer.toml` from the packaged example, with the same manifest and DeviceCap ID as the daemon configuration.
3. Install the signer file with owner root, group `suifleet-signer` and mode 0640. Follow [the setup example](INSTALL_DEVICE_CLIENT.md#signing-service-configuration-signertoml).
4. In the daemon configuration, set `[device.signer]` to `kind = "service"` with socket `/run/suifleet-signer/sign.sock`. Install the daemon configuration last.
5. Check status and logs:

```sh
systemctl status suifleet-signer.socket suifleet-signer.service suifleet.service
journalctl -u suifleet-signer.service -u suifleet.service
```

## Expected result

The daemon gets policy-checked signatures without reading the private key. The signer accepts requests only from the permitted daemon caller, and only for the intended device and report operations.

## Recovery and limits

If a service fails to start, check that the manifest and cap ID match, then check file permissions and unit configuration. Preserve the key and state. To migrate an existing daemon-owned key, stop the services and follow the migration procedure in the technical reference. Never generate a new key just to fix permissions. Root and the signer remain trusted. PKCS#11 and hardware key protection need separate setup. On macOS, the daemon reads the key directly instead of using this service.

## Technical reference

For implementation details, see [Key isolation](KEY_ISOLATION.md).
