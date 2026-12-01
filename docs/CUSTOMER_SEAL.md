# Deliver confidential components with Seal

Encrypt proprietary recipes and artifacts before upload, then let devices decrypt them under an explicit access policy.

## Prerequisites

- A compatible network manifest.
- Verified Seal key servers configured for your fleet.
- An access policy you administer, and activated device identities.

Confirm that your key server providers' authentication, fees, availability and recovery terms meet your needs before you rely on them.

## Steps

1. [Create an access policy](CUSTOMER_ACCESS_POLICIES.md) and grant the devices or groups that should receive the content.
2. In the publishing flow, choose confidential delivery and select that policy. Review the public metadata before uploading: encryption protects the content, but on-chain identifiers stay public.
3. Configure the device and the Linux signer with matching Seal server and threshold settings from your operator's configuration. Store any provider API credentials in separate protected runtime files. Never put them in frontend bundles or reusable images.
4. Publish and deploy a harmless encrypted component first. The device signs a time-limited session, gets keys from the verified servers, decrypts locally and checks the content digests before running anything.
5. Check the devices' authenticated receipts and any failure messages before you expand the rollout.

## Expected result

Only active identities authorized by the policy get keys. An integrity, provider or authorization failure stops the update. The client never falls back to unencrypted delivery.

## Recovery and limits

Before retrying, check server identity proofs, network reachability, the device clock and session expiry, the threshold and the current policy. Keys and content a device already has may stay usable after you revoke access. Offline devices can use only data they already hold; they cannot get new grants. Rotate keys and re-encrypt content when needed. Seal is not a general-purpose KMS or HSM replacement; check it against your own compliance requirements.

## Technical reference

For implementation details, see [Confidential delivery](CONFIDENTIAL_DELIVERY.md).
