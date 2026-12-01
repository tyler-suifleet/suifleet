# Connect applications to native IPC

Use the local Unix-socket API to read component configuration, report health and exchange authorized messages. It is not wire- or SDK-compatible with AWS Greengrass IPC.

## Prerequisites

- Python 3.10+ for the supplied Python SDK, or Node.js 20+ for the [Node.js SDK](CUSTOMER_NODE_SDK.md).
- An installed SuiFleet daemon.
- A separate Unix user for each IPC client, provisioned by your platform.

Components that share the daemon user cannot get individual ACLs.

## Steps

1. Choose a socket directory owned by the daemon, not group- or world-writable, and outside component workspaces. With the shipped strict systemd unit, add a drop-in with `RuntimeDirectory=suifleet` and `RuntimeDirectoryMode=0755` under `[Service]`, then reload units during a maintenance window.
2. Configure `[ipc]` with only the component operations and topics you need. The technical reference has a full ACL example. Use each client's own UID. Never make the daemon UID an administrator.
3. Check the device configuration and restart the service through your service manager. Then run the supplied CLI as an authorized administrator:

```sh
python3 sdk/python/suifleet_ipc.py --socket /run/suifleet/ipc.sock list
```

4. From the component's OS user, test one allowed request and one denied request before you deploy the application.

## Expected result

Access depends on the caller's kernel-verified identity, its configured component name and the operation/topic ACL. A name in the request or a bearer token cannot replace that identity.

## Recovery and limits

Unknown callers are denied. If a request fails, check the UID, ACL and directory ownership instead of widening permissions. SuiFleet does not delete an existing socket automatically: stop the old service, confirm nothing is listening, check the stale path, then remove it. Root and daemon-owned configuration are trusted. IPC does not isolate you from malicious code running as the daemon user.

## Technical reference

For implementation details, see [Component IPC](COMPONENT_IPC.md).
