# Install the device client

The SuiFleet device client is the `suifleet` daemon. It runs on each device
under the device's own identity, watches the network for deployments aimed at
the device and reports results.

A device needs five things:

1. The `suifleet` binary and its service files.
2. A device key, generated on the device. The client prints its public address.
3. The network manifest `deployment.json` for your fleet's network.
4. On Linux, the signing service configuration, `/etc/suifleet/signer.toml`.
   The signing service holds the device key; the daemon cannot start without it.
5. The daemon configuration, `/etc/suifleet/config.toml`.

You write items 4 and 5 after you register or enroll the device. Install the
files in this order: `deployment.json`, then `signer.toml`, then `config.toml`.

## Prerequisites

- Administrative access to the device.
- An operator account in the console for your fleet, with permission to
  register devices.
- Funds for enrollment and for device status reports.

Keep the Device and DeviceCap IDs separate from the device's public address.
They are different values.

## Get the client

Build the client from the `suifleet-edge` crate in the SuiFleet source, or use
a signed release bundle from your fleet operator. Verify every bundle with
[release verification](CUSTOMER_RELEASES.md) and trust roots you received
through an authenticated channel. Do not install unverified binaries.

| Platform | Guide |
|---|---|
| Raspberry Pi and other Yocto targets | [Yocto image and recipe](#yocto-image-and-recipe) and the [Raspberry Pi image guide](CUSTOMER_PI_IMAGE.md#starter-image) |
| macOS 15 on Apple silicon | [macOS package](#macos-package) |
| Debian 12 / Ubuntu 24.04 (amd64, arm64; Linux 6.5 or later) | [Debian and Ubuntu](#debian-and-ubuntu) |
| Rocky Linux 10 (x86_64, systemd, Linux 6.5 or later) | [RPM packaging](RPM_PACKAGING.md) |
| Buildroot (BusyBox init) | [Buildroot packaging](BUILDROOT_PACKAGING.md) |
| Linux without systemd | [OpenRC, SysV, runit and foreground](PORTABLE_LINUX_SERVICE.md) |
| Other Linux with systemd | [Generic Linux](#generic-linux) |

For Windows and 32-bit x86 Linux, see [WINDOWS_RUNTIME.md](WINDOWS_RUNTIME.md)
and [LINUX_X86.md](LINUX_X86.md).

Never copy a device key between devices or into an image, package or
repository. Each device generates its own key at first boot or install.

## Yocto image and recipe

For an existing OpenEmbedded product, follow the
[OpenEmbedded integration guide](CUSTOMER_YOCTO.md) to pin the
[public meta-suifleet layer](https://github.com/tyler-suifleet/meta-suifleet)
and add the client to your image.

The `meta-suifleet` layer packages the client as the `suifleet` recipe, with
first-boot key provisioning and systemd services. To build a Raspberry Pi 3
Model B+ SD image with kas 4.7 on Ubuntu 22.04, run this from a SuiFleet
source checkout:

```sh
export KAS_WORK_DIR=/absolute/path/to/yocto-work
export KAS_BUILD_DIR="$KAS_WORK_DIR/build-pi-image"
kas build kas/pi-image.yml:/absolute/path/to/private-access.yml
```

The private overlay adds your SSH public key. See the
[Raspberry Pi image guide](CUSTOMER_PI_IMAGE.md) for the overlay, flashing and
first login.

The recipe installs client 0.2.3. Images built with client 0.2.1 cannot use a
manifest that requires 0.2.3. Upgrade the package in place on enrolled devices,
or rebuild from the current recipe for new installations. Do not lower the
manifest's supported client range to fit an old image. Run
`make test-yocto-packaging` to catch profile and version mismatches before you
build or flash.

At first boot, `suifleet-provision.service` generates the key without
networking and prints the address (see
[Find the device address](#find-the-device-address)). The image includes
`/etc/suifleet/signer.toml.example` and `/etc/suifleet/config.toml.example` as
templates. The signing service stays stopped until `/etc/suifleet/signer.toml`
exists. The daemon, `suifleet.service`, stays stopped until
`/etc/suifleet/config.toml` exists.

## Migrate an enrolled Linux device in place

Use the migration-capable Yocto, Debian or RPM package to move a device with a
file-backed identity at `/etc/suifleet/device.key` to the signing service, or
to move an enrolled device to a different deployment.

The package upgrade creates the signer account and gives it the key. A device
whose configuration still gives the daemon direct key access is parked until
migration finishes. The upgrade keeps the enrolled configuration and journal
and sends no transactions. Systemd keeps the services stopped across reboots
until migration succeeds.

Before you start:

- Schedule a maintenance window.
- Back up the configuration and state securely.
- Finish any in-progress platform firmware operation.
- Review custom systemd units and drop-ins. Make sure none can start an old
  process or point the client at the old manifest.

Install the verified migration-capable package with your package manager. On
Yocto, build recipe revision `1.0-r1` or later with the
[enrollment companion layer](YOCTO_PACKAGING.md) enabled. Devices that already
use the signer start at the same `prepare` step:

```sh
sudo /usr/sbin/suifleet-migrate prepare
```

This stops SuiFleet and archives the old configuration, including the
manifest, signer policy, local environment and firmware settings. It moves
`/var/lib/suifleet` to a root-only archive beside it and creates an empty state
directory. The archived journal stays tied to the old deployment. If you used a
custom state path, archive it with the old deployment and use the default
state path in the new enrollment template. Unmount or move a mounted state
directory before you run `prepare`.

Next, follow the [first-boot enrollment workflow](CUSTOMER_ENROLLMENT.md) for
the **destination** deployment. Install its trusted `first-boot.toml` and
attach the private writable media with the new claim, verified manifest and
optional configuration template. Review the template and updater settings,
then run:

```sh
sudo /usr/sbin/suifleet-migrate enroll
sudo systemctl enable --now suifleet-signer.socket suifleet-enrollment.path
sudo systemctl start suifleet.service
```

If you use the Yocto firmware helper, restart its trigger with
`sudo systemctl start suifleet-firmware.path`.

Enrollment keeps the original signing key and installs new Device and
DeviceCap IDs after it verifies the destination deployment and claim. If it
fails, the device stays parked. Fix the reported problem and retry with the
same media, especially after an interrupted submission. On success the command
prints both archive locations. Check `systemctl status suifleet.service` and
confirm the original device address appears with the new IDs in the
destination fleet. Retire the old registration through the old fleet's
operator.

## macOS package

Build and install as root:

```sh
cargo build --locked --release --manifest-path suifleet-edge/Cargo.toml
sudo suifleet-edge/packaging/macos/install.sh suifleet-edge/target/release/suifleet
```

The installer creates the `_suifleet` account, installs
`/usr/local/bin/suifleet` and the LaunchDaemon, generates
`/etc/suifleet/device.key` once and prints the address. It writes no
configuration and starts nothing. After you write `deployment.json` and
`config.toml` (root-owned, mode 0644), start the service:

```sh
sudo launchctl bootstrap system /Library/LaunchDaemons/org.suifleet.daemon.plist
```

See the [macOS guide](CUSTOMER_MACOS.md) for service control, logs and limits.

## Debian and Ubuntu

Install a verified local `.deb` or use the signed APT snapshot from your
operator. See [Debian packaging](DEBIAN_PACKAGING.md) for supported profiles,
version pinning and data retention. The packages require systemd and Linux 6.5
or later for the isolated signer.

To install, enroll and upgrade many existing hosts, use the
[Ansible examples](ANSIBLE.md). They follow the same order and generate each
device's key on the device.

## Generic Linux

Select and verify a [versioned bundle](CUSTOMER_RELEASES.md). As an
unprivileged user, extract the inner archive listed in its manifest into a
staging directory. These commands assume the extracted `suifleet` directory is
in your current directory and that the two system accounts do not exist yet.
When upgrading, reuse the accounts, stop the running units before replacing
files, and keep the existing configuration, identity and journals.

```sh
F=suifleet/systemd
sudo useradd --system --no-create-home --home-dir /var/lib/suifleet --shell /usr/sbin/nologin --user-group suifleet
sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin --user-group suifleet-signer
sudo install -d -m 0750 -o root -g suifleet /etc/suifleet
sudo install -d -m 0700 -o suifleet -g suifleet /var/lib/suifleet
sudo install -m 0755 suifleet/bin/suifleet /usr/bin/suifleet
sudo install -D -m 0755 suifleet/libexec/suifleet-provision /usr/libexec/suifleet-provision
sudo install -m 0644 "$F"/suifleet*.service "$F"/suifleet*.path "$F"/suifleet*.socket /etc/systemd/system/
sudo install -m 0640 -o root -g suifleet-signer "$F/signer.toml.example" /etc/suifleet/signer.toml.example
sudo install -m 0640 -o root -g suifleet "$F/config.toml.example" /etc/suifleet/config.toml.example
sudo systemctl daemon-reload
sudo systemctl start suifleet-provision.service
```

Install the release trust file root-owned, mode 0644. Then provision and
enroll as described below, and enable the signer socket and enrollment path as
described in
[signing service configuration](#signing-service-configuration-signertoml).
The same binary also runs the signer. Your platform operator supplies any
platform updater tools.

The included units require systemd, and the signer requires Linux 6.5 or later
to check caller identity. On an older kernel or a host without systemd, use the
[portable signer setup](KEY_ISOLATION.md#portable-linux-signer). That setup
supports [managed client updates](DAEMON_UPDATE.md#managed-updates-with-the-portable-signer)
with a platform-approved executable. The systemd signer uses package-managed
updates.

Keep device keys isolated from the daemon account. See
[key isolation](KEY_ISOLATION.md) for signer and PKCS#11 build requirements.
The standard bundles do not enable PKCS#11. To use a hardware key, build with
that feature and test it with your token.

## Find the device address

The device address is the public Sui address of the device's own key. It is
not your wallet address, and it is safe to share.

When the key is first created, the client prints one line:

```text
SuiFleet device address: 0x3f2a…   (0x followed by 64 hexadecimal characters)
```

The macOS installer prints this line. On Linux it is in the provisioning
journal. To read it again:

```sh
sudo cat /etc/suifleet/device.address
journalctl -u suifleet-provision.service     # Yocto image and generic Linux
sudo suifleet --derive-address /etc/suifleet/device.key
```

Copy the whole value, from `0x` to the end, into the console. `device.key` is
secret: never display or copy it.

## Network manifest (deployment.json)

`deployment.json` names the network, the SuiFleet package and its shared
objects. The device refuses to start with a manifest for a different chain or
a superseded release. Get it from one of these:

- The console's **Download connection settings** button. It saves the
  `deployment.json` for the network shown in the console. It does not include
  the Device or DeviceCap IDs, the signer configuration or the daemon
  configuration.
- Enrollment media from Devices → Add devices, which already include it.
- A publisher's release directory, `deployments/ENV/current/`
  ([DEPLOYMENT_MANIFEST.md](DEPLOYMENT_MANIFEST.md)).

Install it first, as `/etc/suifleet/deployment.json`, root-owned. On Linux use
group `suifleet` and mode 0640.

## Signing service configuration (signer.toml)

On Linux the signing service (`suifleet-signer.service`) holds the device key,
not the daemon, so components the daemon runs cannot read it
([signing service](CUSTOMER_KEY_ISOLATION.md)). The daemon asks this service
for the device address at startup, so install `/etc/suifleet/signer.toml`
**before** `config.toml`. When the file appears, the key file is handed to the
service's user. A minimal file:

```toml
# /etc/suifleet/signer.toml
manifest_path = "deployment.json"
device_cap_id = "0x<DEVICE_CAP_ID>"
keypair_path = "/etc/suifleet/device.key"
caller_unit = "suifleet.service"
```

Use the same `manifest_path` and DeviceCap ID as in `config.toml`. Start from
`/etc/suifleet/signer.toml.example`, which also lists the optional Seal, fleet
budget and PKCS#11 settings. Install it root-owned, group `suifleet-signer`,
mode 0640:

```sh
sudo install -m 0640 -o root -g suifleet-signer signer.toml /etc/suifleet/signer.toml
```

macOS has no signing service. The daemon reads the key itself (see the
[macOS guide](CUSTOMER_MACOS.md)), so skip this step there.

For a batch of new Linux devices, use [first-boot enrollment](CUSTOMER_ENROLLMENT.md)
to install the manifest, signer and daemon settings from provisioning media.
The manual steps below are for single devices or devices that are already
enrolled.

## Configuration file

`/etc/suifleet/config.toml` names the manifest, the device's on-chain IDs and
how updates are applied. Install it **last**, after `deployment.json` and
`signer.toml`. On Linux, its appearance starts the daemon. A minimal Linux
configuration:

```toml
# /etc/suifleet/config.toml
[sui]
manifest_path = "deployment.json"

[device]
device_object_id = "0x<DEVICE_OBJECT_ID>"
device_cap_id = "0x<DEVICE_CAP_ID>"

[device.signer]
kind = "service"
socket = "/run/suifleet-signer/sign.sock"

[apply]
command = "/usr/bin/false"   # choose your installed updater explicitly
timeout_seconds = 600
allow_recipe_commands = false

[runtime]
state_dir = "/var/lib/suifleet"
```

Install it root-owned, group `suifleet`, mode 0640:

```sh
sudo install -m 0640 -o root -g suifleet config.toml /etc/suifleet/config.toml
```

On macOS, replace the `[device.signer]` table with
`keypair_path = "/etc/suifleet/device.key"` under `[device]`, and install both
files root-owned, mode 0644.

The Device and DeviceCap IDs come from registration or enrollment. Every
option is documented in
[`suifleet-edge/config.example.toml`](../suifleet-edge/config.example.toml).
To check a configuration against the network, run:

```sh
sudo suifleet --check-config /etc/suifleet/config.toml
```

It prints `Verified deployment configuration` on success.

## First-boot enrollment

With enrollment, the device registers itself and you never copy an address.
In the console, open Devices → Add devices, create a batch, add serial numbers
and download the credential media. Copy each device's `enroll.toml`, `claim.key` and
`deployment.json` to its provisioning media. After provisioning, run this on
the device:

```sh
sudo suifleet --enroll /path/to/enroll.toml
```

It prints JSON with `device_address`, `device_object_id` and `device_cap_id`.
Write the DeviceCap ID into `signer.toml` and both IDs into `config.toml`, then
install them in that order. See [Enrollment](CUSTOMER_ENROLLMENT.md) for
details, claim funding and security.

## Register by address

Without enrollment, register one device at a time:

1. Read the device address as described above.
2. In the console, open Get started, or Devices → Register by address. Paste
   the address and choose the architecture. Approve the transaction in your
   wallet.
3. Copy the Device object ID from the Devices page (show technical details).
   Registration sends the DeviceCap to the device address. Read its ID from
   the registration transaction's created objects in a Sui explorer, or list
   the objects the address owns (`sui client objects DEVICE_ADDRESS`). Put the
   DeviceCap ID into `signer.toml` and both IDs into `config.toml`, then
   install them in that order.
4. Give the device a little SUI for status reports, or fund it from your
   device funds (Billing → Funds for your devices) during registration.

<a id="check-that-it-is-running"></a>

## Expected result: check that it is running

On Linux:

```sh
systemctl status suifleet.service
journalctl -u suifleet.service -f
```

On macOS, use `launchctl print system/org.suifleet.daemon` and read
`/var/log/suifleet/daemon.log`. The device shows as online on the Devices page
after its first report. Registration alone does not mean the client is
installed or running.

<a id="limits"></a>

## Recovery and limits

- To recover from a configuration error without losing the device identity or
  history, follow
  [troubleshooting without losing state](OPERATIONS.md#troubleshooting-without-losing-state).
- Never delete `device.key` or `/var/lib/suifleet` to fix a network or
  configuration problem.
- The generic Linux steps install the same files as the Yocto recipe. They are
  not a distribution package.
- Your platform installer owns OS installation, reboot and firmware rollback.

## Technical reference

For implementation details, see the [runtime configuration reference](../suifleet-edge/config.example.toml) and the [deployment manifest](DEPLOYMENT_MANIFEST.md).
