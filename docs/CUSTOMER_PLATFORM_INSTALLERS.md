# Configure platform installers and application recovery

Connect the platform installer you choose to SuiFleet's authenticated artifacts. SuiFleet does not pick an updater for you or decide when to reboot.

## Prerequisites

- A platform update tool that you have installed and tested on its own.
- An absolute path to its executable, the permissions the daemon user needs, and persistent storage for the journal.

Your platform tool owns OS installation, partitions, boot confirmation and firmware rollback.

## Steps

1. Set the installer command in the device configuration. This safe starting value refuses every installation until you choose a real tool:

```toml
[apply]
command = "/usr/bin/false"
timeout_seconds = 600
allow_recipe_commands = false
```

2. Replace the command once you have checked its arguments and required privileges. SuiFleet appends the artifact path as a single argument. Direct commands run as the daemon user. Privileged helpers need their own root-owned command configuration.
3. Run `sudo suifleet --check-config /etc/suifleet/config.toml`, then test a harmless artifact on an isolated device.
4. Preserve `/var/lib/suifleet` and any helper spool directory across platform-controlled restarts. For supervised application recovery, configure a per-component recovery command and retained version, as described in the technical reference.

## Expected result

The client authenticates the recipe and artifact, runs the configured command and records the result it reports. An exit code of zero does not by itself confirm a healthy firmware boot.

## Recovery and limits

If a destructive command is interrupted, its outcome may be unknown. Check your platform's logs and the SuiFleet journal. Never replay the command automatically, delete the journal or mark an unknown result as Applied. Once you know the actual device state, start a new deployment. Application process recovery is separate from OS rollback.

## Technical reference

For implementation details, see [Platform installers](PLATFORM_INSTALLERS.md).
