# Manage access policies

Choose who can decrypt a new confidential release. Access policies do not grant deployment or fleet administration rights.

## Prerequisites

- A connected account that holds the policy's AccessAdminCap, on the correct network.
- Verified encryption key servers configured for your fleet.
- The activated devices, groups you administer, or full account addresses you want to grant.

## Steps

1. Open **Software**, expand **Who can open private releases** and create a policy with a recognizable name.
2. Grant access to an activated device, a group you administer or a full Sui account address. A group grant follows the group's current membership.
3. Review and sign the transaction. Refresh and confirm the grant appears.
4. Select the policy when publishing a confidential version in **Software** or uploading a confidential file directly from **Updates**. Changing the selected policy does not re-encrypt earlier releases.
5. Remove grants you no longer need, and review recipients before each new release.

## Expected result

Authorized recipients can request the release's keys from the configured key servers. Unauthorized or revoked identities fail the policy check. There is no fallback to unencrypted delivery.

## Recovery and limits

If no policies appear, retry the read before assuming there are none. If controls are unavailable, check the connected account, network and configured key servers. A rejected write keeps your inputs. If you are unsure whether a submission went through, check it before retrying. Revocation cannot recall cached keys or content a device already decrypted. Rotation retires earlier key epochs for new requests; re-encrypt and redeploy any content devices still need.

## Technical reference

For implementation details, see [Access policies](ACCESS_POLICIES.md).
