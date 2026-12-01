# Build a Raspberry Pi image

Build an SD card image for Raspberry Pi 3 Model B+ with the SuiFleet client
included. There are two profiles:

- **Development image** (`kas/pi-image.yml`): includes your SSH public key so
  you can log in over the network right away.
- **Starter image** (`kas/pi-starter.yml`): ships with no SSH keys and is set
  up for automatic first-boot enrollment of many units.

## Prerequisites

- A Linux Yocto build host with kas 4.7 and a SuiFleet source checkout.
- Enough disk space for a full Yocto build (two builds for the starter image).
- For the development image, your own SSH **public** key in a private access
  overlay. The overlay must never contain a private SSH key, a device identity
  or an enrollment secret.
- For the starter image, the deployment manifest from the console.

## Steps

To build the development image:

1. Create the private SSH access overlay described in the
   [image reference](PI_IMAGE.md). Put your authorized public key in it.
2. From the source checkout, build:

```sh
export KAS_WORK_DIR=/absolute/path/to/yocto-work
export KAS_BUILD_DIR="$KAS_WORK_DIR/build-pi-image"
kas build kas/pi-image.yml:/absolute/path/to/private-access.yml
```

3. Keep the image, its checksum, the package manifest and the exact source and
   layer revisions together. Before you hand the image to anyone, inspect the
   boot and root partitions, wired DHCP, SSH access and the included service
   files.
4. Flash the card and boot the Pi on wired Ethernet. Verify the SSH host key
   fingerprint through a trusted console, read `/etc/suifleet/device.address`,
   and finish [device setup](INSTALL_DEVICE_CLIENT.md).

## Starter image

The starter profile targets `raspberrypi3-64` and uses wired DHCP. It has no
authorized SSH keys. To enable SSH, use trusted local access to install your
SSH **public** key in `/home/operator/.ssh/authorized_keys` (directory mode
0700, file mode 0600, both owned by `operator`). The `operator` account has
administrative access.

For batch onboarding, follow
[automatic Linux first boot](ENROLLMENT.md#automatic-linux-first-boot) to stage
the batch configuration and per-unit media after you write each card.

### Build and verify

Use new, separate paths for the work and output directories:

```sh
python3 scripts/build_pi_starter.py --manifest /path/to/deployment-manifest.json \
  --work /build/starter-work --out /build/starter-bundle
```

The script builds with the public Scarthgap layer and the pinned BSP and
toolchain. It checks that the deployment manifest matches the network the
starter profile is built for and that the manifest supports the client
version in the image. It also checks that the automatic first-boot enrollment
service is present. It runs two independent builds, compares the images and
their package inventories, and inspects the disk with the pinned Yocto
filesystem tools. The result is an unsigned bundle in the output directory.

If your operator supplies a signed starter bundle, put all of its files in one
directory. Before you decompress or flash it, verify it with a trusted
SuiFleet CLI and trust roots you obtained separately:

```sh
suifleet --verify-release /path/to/bundle /path/to/trust.toml raspberrypi3-64-starter
(cd /path/to/bundle && sha256sum -c SHA256SUMS)
```

The signed manifest covers the image, checksums, SPDX package inventory, build
record and target deployment manifest. See
[release signing and verification](RELEASES.md) for details.

## Expected result

The build produces a bootable SD image with the SuiFleet client included.
After first boot, the device prints its address and waits for registration or
enrollment.

## Recovery and limits

- If the build produces no image, treat it as a failed build. Do not ship a
  file name without the image behind it.
- Do not erase a used card's keys or journals to fix network configuration.
- Test boot, networking, power loss and firmware recovery on your own hardware
  before you deploy to the field. Your platform installer owns reboot and
  rollback.

## Technical reference

For implementation details, see [the Raspberry Pi image reference](PI_IMAGE.md).
