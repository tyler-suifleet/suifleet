# Connect an account

Connect the account that holds your fleet authority. Signing in does not give you device ownership or access to another account's funds.

## Prerequisites

- The correct console address.
- A supported wallet, or Google sign-in if your console offers it.

Keep recovery phrases and private keys in your wallet. The console never asks for them.

## Steps

1. Open the console and select the account connection control. Choose a wallet or the Google option. If Google sign-in is not offered, use a wallet or ask your operator.
2. Check the account and network shown before you fund or register anything. Keep test and production networks separate.
3. Open the fleet page you need. If the inventory is empty, make sure you connected the account that holds the owner or admin capability.
4. For each write, review the wallet request, network and fee. Wait for the transaction to succeed and the page to refresh. A digest alone does not mean success.
5. Disconnect on shared computers. Reconnect when a session expires or you switch accounts.

## Expected result

The console shows your account and the fleet data it is authorized to see. If you reject a request in the wallet or the network does not match, the action stops and the console shows an error.

## Recovery and limits

If your session expired, reconnect and refresh before you retry. If you submitted a transaction but are unsure whether it went through, check its result before trying again. Never enter wallet secrets into a support or troubleshooting form.

## Technical reference

For implementation details, see [Wallet onboarding](WALLET_ONBOARDING.md).
