# Migrate from AWS IoT Greengrass

Plan your migration by capability and application behavior. SuiFleet provides native fleet management and local services. It is not a drop-in replacement for the AWS SDK, AWS IPC or the Greengrass control plane.

## Prerequisites

- An inventory of your recipes, lifecycle scripts, IPC calls, cloud credentials and target platforms.
- A test device and the artifacts each recipe needs.
- A way to recover your existing Greengrass deployment while you test.

## Steps

1. Separate native capabilities from AWS protocol dependencies. SuiFleet natively supports component supervision, configuration, messaging, shadows, streams and LAN client-device services. AWS cloud adapters need explicit configuration and their own AWS credentials.
2. On **Software**, open **Advanced publishing tools** → **Import Greengrass recipe**. Supply a JSON or YAML recipe and bind every required artifact. The importer does not fetch S3 URIs for you.
3. Review every rejection and reported difference. The importer translates install, run and shutdown, plus selected configuration and dependencies. Bootstrap, startup, recover and uninstall steps, and unsupported privilege or environment features, need manual porting.
4. Port AWS IPC clients to the [native IPC interface](CUSTOMER_COMPONENT_IPC.md). Give each component its own Unix identity and explicit ACLs. Unmodified AWS component SDKs do not work with it.
5. Test installation, readiness, configuration changes, restart and failure handling with harmless content before you move a group. Keep your platform's recovery procedure in place.

## Expected result

A supported recipe becomes a validated native version, with any differences listed. An unsupported recipe fails with reasons instead of silently changing behavior.

## Recovery and limits

Keep rejected recipes out of production. Fix or port the reported feature; do not suppress validation. Check each capability you rely on against the compatibility matrix below rather than assuming full Greengrass parity.

See the [machine-readable compatibility matrix](../interfaces/compat/greengrass-compat.json), [messaging reference](MESSAGING.md), [shadows reference](SHADOWS.md) and [streams reference](STREAMS.md).

## Technical reference

For implementation details, see [Greengrass compatibility](GREENGRASS_COMPATIBILITY.md).
