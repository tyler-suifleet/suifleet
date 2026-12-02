# Understand fleet authority and encryption

Give each operator, device or recipient only the authority they need. Deploying software and decrypting confidential content are separate permissions.

## Prerequisites

- An inventory of device owner capabilities, group administration, deployer roles, access policies, control of your device funds and external credentials.
- Each recipient's account address, confirmed through a trusted channel.

## Steps

1. Decide which permission you are granting. A scoped deployer role covers only its allowed groups. It does not grant general administration, direct-device deployment or deletion.
2. For decryption, use **Software** → [Who can open private releases](CUSTOMER_ACCESS_POLICIES.md). A policy grant lets a recipient request keys. It does not allow publishing, deploying or device operations.
3. For device identity, use [registration or enrollment](INSTALL_DEVICE_CLIENT.md). Never put an administrator recovery phrase on a device.
4. To change administrators, follow [Transfer fleet ownership](CUSTOMER_HANDOVER.md) (**Settings** → **Advanced**). Review every kind of authority; transferring one object does not hand over the whole fleet.
5. After each change, check the transaction result and confirm the recipient's actual permissions.

## Expected result

Each account can perform only the operations you granted. Devices sign with their own identity. Administrators do not approve individual confidential downloads or share a fleet password.

## Recovery and limits

If an account or device is compromised, revoke the relevant role or policy and rotate affected credentials. Deployer roles and access-admin capabilities can be transferred by their holder, so treat them as delegable. Revocation stops future authorization once it takes effect. It cannot recall plaintext or keys already fetched. Hiding something in the console is not access control.

## Technical reference

For implementation details, see [Access and encryption](ACCESS_AND_ENCRYPTION.md).
