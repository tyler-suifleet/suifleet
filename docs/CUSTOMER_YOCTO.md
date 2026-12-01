# Integrate SuiFleet into an OpenEmbedded image

The [public meta-suifleet layer](https://github.com/tyler-suifleet/meta-suifleet)
adds SuiFleet to your Yocto or OpenEmbedded image. It supplies the device
client, the isolated signer, systemd units and first-boot key provisioning.
Your product supplies the BSP, kernel, storage layout, distro policy, network
and access configuration.

The layer has `kirkstone`, `scarthgap` and `wrynose` branches. Pin a full
commit for your series.

## Prerequisites

Start with a clean build directory on a host supported by your OE release.
Use the upstream revisions in the matching [pinned kas profile](../kas/):

| Series | Profile | Rust toolchain |
| --- | --- | --- |
| Scarthgap | `packaging.yml` | `meta-lts-mixins` on `scarthgap/rust` |
| Wrynose | `packaging-wrynose.yml` | OE-Core |
| Kirkstone | `packaging-kirkstone.yml` | `meta-lts-mixins` on `kirkstone/rust` |

Use matching OE-Core and `meta-openembedded/meta-oe` revisions. Keep each
series in its own build directory and TMPDIR. The example below uses
Scarthgap. Read the [legacy series guidance](YOCTO_LEGACY_SERIES.md) before
choosing Kirkstone for a product.

## Add the software layer

In an initialized build shell, set `SUIFLEET_LAYER_COMMIT` to the full commit
from the matching profile or your product's pin. Set `SUIFLEET_LAYER_DIR` to an
absolute path outside the build directory. Then run:

```sh
git clone https://github.com/tyler-suifleet/meta-suifleet.git "$SUIFLEET_LAYER_DIR"
git -C "$SUIFLEET_LAYER_DIR" checkout --detach "${SUIFLEET_LAYER_COMMIT:?set the verified layer commit}"
test "$(git -C "$SUIFLEET_LAYER_DIR" rev-parse HEAD)" = "$SUIFLEET_LAYER_COMMIT"
bitbake-layers add-layer "$SUIFLEET_LAYER_DIR"
bitbake-layers show-layers
bitbake-layers show-recipes suifleet
```

Confirm `BBLAYERS` includes core, `meta-oe`, the Rust mixin where required,
your product layers and the root of the meta-suifleet checkout. This example
does not use the companion layers from the SuiFleet source. Set init, package
and access policy in your product distro or image.

## Generic ARM64 QEMU example

In a disposable OE build with the matching layers, add this to
`conf/local.conf`. For a product build, keep your own machine and image recipe
and apply the same package selection.

```bitbake
MACHINE = "qemuarm64"
DISTRO = "poky"
DISTRO_FEATURES:append = " systemd usrmerge"
DISTRO_FEATURES_BACKFILL_CONSIDERED:append = " sysvinit"
VIRTUAL-RUNTIME_init_manager = "systemd"
VIRTUAL-RUNTIME_initscripts = ""
IMAGE_INSTALL:append = " suifleet"
IMAGE_FSTYPES = "ext4"
INHERIT += "suifleet-core-fixes"
RUST_LLVM_TARGETS = "AArch64;X86"
QEMU_TARGETS = "aarch64"
PACKAGECONFIG:remove:pn-qemu-system-native = "virglrenderer epoxy"
```

The opt-in class applies the OE-Core recipe fixes listed in the
[layer README](https://github.com/tyler-suifleet/meta-suifleet/blob/scarthgap/README.md).
Use glibc and persistent writable storage for `/etc/suifleet` and
`/var/lib/suifleet`. In a product image, put the `IMAGE_INSTALL` line in the
image recipe or your existing packagegroup. The `suifleet` package includes the
signer and provisioning units. Add `suifleet-walrus-codec` only for Walrus
archive workflows; it pulls in `suifleet-node` and requires ARM64 with glibc.
The minimal image needs neither.

```sh
bitbake -p
bitbake -c fetch suifleet
bitbake suifleet
oe-pkgdata-util list-pkg-files suifleet
bitbake core-image-minimal qemu-system-native
runqemu qemuarm64 core-image-minimal ext4 nographic slirp
```

For a disposable Scarthgap console login, add
`EXTRA_IMAGE_FEATURES:append = " debug-tweaks"` before building the image.
Use your product's login policy for images you ship.

## Raspberry Pi 3 Model B+ example

See the [Raspberry Pi image guide](CUSTOMER_PI_IMAGE.md) for the kas profile
with the Raspberry Pi BSP, SD image settings and access overlay. That profile
starts from the SuiFleet source and pulls in the public layer plus the
integration and enrollment companion layers. Its BSP and distro settings do
not carry over to QEMU or other boards. Other boards need their own BSP and
testing on the target.

Userspace version and the running kernel are independent. Record `uname -r`
and check the systemd and kernel prerequisites. The signer's strong caller
check requires `SO_PEERPIDFD`, so a Kirkstone userspace on a newer kernel can
behave differently from the same userspace on a 5.15 kernel.

## Expected result and first-boot enrollment

1. Record your layer commits, toolchain version and the recipe shown by
   `bitbake-layers show-recipes suifleet`. BitBake checks the source archive
   against the recipe's SHA-256 during fetch. Compare the source revision,
   Cargo lock digest and client version in `/usr/share/suifleet/build-info`
   with the recipe and the manifest's supported client range. Keep the source
   pin, generated crate include and lock digest in sync.
2. Inspect the image manifest for `suifleet`. Check that the rootfs contains
   `/usr/bin/suifleet`, the daemon and provisioning services, the signer
   socket and service, the enrollment path unit and the configuration
   templates. Confirm the image contains no device key, live configuration,
   enrollment credential or journal.
3. On the target, first-boot provisioning generates the device key. Run
   `systemctl status suifleet-provision.service` and read the public address
   from `journalctl -u suifleet-provision.service`. Then
   [register or enroll that address](INSTALL_DEVICE_CLIENT.md#find-the-device-address)
   on your network.
4. On the target, install the `deployment.json` from the console. Install the
   signer configuration as `root:suifleet-signer`, mode `0640`. Install
   `config.toml` last as `root:suifleet`, mode `0640`. Use the packaged
   examples and the exact paths and fields in the installation guide. Check
   `systemctl status suifleet.service suifleet-signer.socket` and the daemon
   journal for a clean start, and confirm the console shows the device. The
   public layer at `c78e6297691b38da87989a7ec279734a6669e379` supports
   registration by address and the `suifleet --enroll` command. For automatic
   first-boot enrollment, add `suifleet-edge/meta-suifleet-enrollment` from
   the SuiFleet source to `BBLAYERS` and follow the
   [enrollment guide](CUSTOMER_ENROLLMENT.md).
5. Keep `/etc/suifleet` and `/var/lib/suifleet`, with their owners and modes,
   across image replacement and rollback. To move an existing device to the
   enrollment companion packaging, use the
   [in-place migration procedure](INSTALL_DEVICE_CLIENT.md#migrate-an-enrolled-linux-device-in-place).
   Check that the address and journals survive a restart or update. Your
   platform owns updater selection, OS installation, reboot, boot confirmation
   and firmware rollback.

## Recovery and limits

If a build fails, note the layer and source pins with the failing task. Check
that the layer branch matches your series and that all pinned sources are
reachable. If startup fails after enrollment, check unit status, configuration
permissions and manifest compatibility before you change any device state.

Test each board you ship on real hardware, including boot, power loss and
update recovery. A QEMU boot only shows how the emulated image behaves.

## Technical reference

For implementation details, see [Yocto packaging](YOCTO_PACKAGING.md).
