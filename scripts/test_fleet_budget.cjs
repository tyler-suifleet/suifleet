// SF-083 frontend: the up-front estimate against the measured SF-054 costs,
// serverless card checkout, purchase status, budget and per-device account
// transactions and reads, owner alerts, fleet storage funding/purchase
// transactions, and the fleet-paid upload flow (pinned-package check,
// register effects, sliver write and certification) against a stubbed
// Walrus client. Offline; no wallet, provider or network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loader, appRequire } = require("./frontend_test_utils.cjs");

const root = path.resolve(__dirname, "..");
const evidence = (name) => JSON.parse(fs.readFileSync(path.join(root, "docs/business/sf054", name), "utf8"));
const quotes = evidence("network-quotes.json"), scenario = evidence("scenario.json"), rates = evidence("blob-rate-calculations.json");
const protocol = JSON.parse(fs.readFileSync(path.join(root, "interfaces/fleet-v1.json"), "utf8"));

// A manifest whose package has the fleet budget.
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifests/fixture.localnet.json"), "utf8"));
for (const name of protocol.optional_type_origins.fleet_budget) manifest.type_origins[name] = manifest.call_package_id;
process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST = JSON.stringify(manifest);
const load = loader();
const costs = load("lib/network-costs.ts");
const onramp = load("lib/onramp.ts");
const budget = load("lib/fleet-budget.ts");
const { fleet_budget_GasAccountBcs } = load("lib/fleet-protocol.ts");
const { bcs } = appRequire("@mysten/sui/bcs");

// The estimate combines recorded SF-127 receipt effects with SF-054 rates.
const sf127 = JSON.parse(fs.readFileSync(path.join(root, "docs/validation/sf127-localnet.json"), "utf8"));
assert.equal(sf127.result, "PASS");
assert.equal(sf127.targets, 1000);
const singles = sf127.receipt_transactions.filter((t) => t.count === 1);
assert.ok(singles.some((t) => t.start === sf127.targets - 1), "measured at 1,000 targets");
const receipt = singles.reduce((a, b) => BigInt(a.computation) + BigInt(a.storage) - BigInt(a.rebate) > BigInt(b.computation) + BigInt(b.storage) - BigInt(b.rebate) ? a : b);
assert.ok(receipt.digest, "receipt effects have transaction provenance");
// Localnet receipt effects use the same reference price as the historical Testnet measurements.
assert.equal(costs.MEASURED.referenceGasPrice, BigInt(quotes.testnet.epoch.referenceGasPrice));
const net = (effects) => costs.netMist(effects, costs.MEASURED.referenceGasPrice);
const receiptNetMist = net(costs.MEASURED.receipt), drawNetMist = net(costs.MEASURED.draw);
assert.deepEqual(costs.MEASURED.receipt, { computation: BigInt(receipt.computation), storage: BigInt(receipt.storage), rebate: BigInt(receipt.rebate) });
assert.equal(receiptNetMist, BigInt(receipt.computation) + BigInt(receipt.storage) - BigInt(receipt.rebate));
// The SF-054 rates: gas at the measured Testnet price, Walrus at the SF-054 Mainnet snapshot.
const SF054 = { ...costs.MAINNET_QUOTE, referenceGasPrice: costs.MEASURED.referenceGasPrice,
  walrusStoragePrice: costs.MEASURED.walrus.storagePricePerUnit, walrusWritePrice: costs.MEASURED.walrus.writePricePerUnit };
const sf083 = JSON.parse(fs.readFileSync(path.join(root, "docs/validation/sf083-testnet.json"), "utf8"));
// The latest finished run that measured a draw; that draw must have succeeded and its net must follow from its effects.
const drawRun = sf083.runs.filter((run) => run.finished && run.measured?.draw_gas).at(-1);
assert.ok(drawRun, "a finished testnet run measured a draw");
const drawGas = drawRun.measured.draw_gas;
const drawTx = drawRun.transactions.find((t) => t.digest === drawGas.digest);
assert.equal(drawTx?.status, "success", "the measured draw succeeded");
assert.equal(BigInt(drawGas.net_mist), BigInt(drawGas.computationCost) + BigInt(drawGas.storageCost) - BigInt(drawGas.storageRebate));
assert.equal(BigInt(drawTx.gas_mist), BigInt(drawGas.net_mist));
assert.deepEqual(costs.MEASURED.draw, { computation: BigInt(drawGas.computationCost), storage: BigInt(drawGas.storageCost), rebate: BigInt(drawGas.storageRebate) });
assert.equal(drawNetMist, BigInt(drawGas.net_mist), "draw cost measured on testnet");
assert.equal(costs.MEASURED.minComputationMist, BigInt(1_000_000));
assert.equal(costs.MEASURED.walrus.nShards, quotes.walrus.n_shards);
assert.equal(costs.MEASURED.walrus.storagePricePerUnit, BigInt(quotes.walrus.storage_price_per_unit_size));
assert.equal(costs.MEASURED.walrus.writePricePerUnit, BigInt(quotes.walrus.write_price_per_unit_size));
assert.equal(costs.MEASURED.usd.SUI, Number(scenario.token_prices.SUI.usd));
assert.equal(costs.MEASURED.usd.WAL, Number(scenario.token_prices.WAL.usd));
assert.equal(costs.MEASURED.usd.observedAt, scenario.token_prices.SUI.observed_at);
// The on-chain encoded-length formula reproduces the SDK's exact sizes and costs.
for (const rate of rates) {
  assert.equal(costs.encodedBlobLength(rate.ciphertext_bytes), BigInt(rate.encoded_bytes));
  const cost = costs.blobCostFrost(rate.ciphertext_bytes, rate.requested_epochs);
  assert.equal(cost.units, BigInt(rate.units_mib));
  assert.equal(cost.storage, BigInt(rate.storage_frost));
  assert.equal(cost.write, BigInt(rate.write_frost));
}
console.log("PASS: estimate inputs equal the SF-127 measured v3 receipt, SF-054 Walrus rates, exact RS2 sizes and spot quotes, and the SF-083 testnet draw");

// The SF-054 scenario: 1000 devices, 4 shared releases, one report each per release.
const base = { devices: 1000, months: 1, receiptsPerDeviceMonth: 4, anchorsPerDeviceMonth: 0, releasesPerMonth: 4,
  artifactBytes: rates[0].ciphertext_bytes, dataBytesPerDeviceMonth: 0, storageEpochs: 2, floatMist: BigInt(60_000_000),
  drawMist: BigInt(50_000_000), marginPercent: 0 };
const sf054 = costs.estimate(base, SF054);
assert.equal(sf054.artifactFrost.toString(), evidence("scenario-result.json").subtotals["mainnet:estimated:FROST"]);
assert.equal(sf054.deviceTransactions, 4000);
assert.equal(sf054.gasMist, BigInt(4000) * receiptNetMist, "the float covers four receipts: no draws");
assert.equal(sf054.floatsMist, BigInt(1000) * base.floatMist);
assert.equal(sf054.suiDepositMist, sf054.gasMist + sf054.floatsMist);
// Spend beyond the float needs draws, each paying its own gas; headroom applies to spend, not floats.
const busy = costs.estimate({ ...base, devices: 2, receiptsPerDeviceMonth: 200, marginPercent: 10 }, SF054);
const perDevice = BigInt(200) * receiptNetMist;
const draws = Number((perDevice - base.floatMist + base.drawMist - BigInt(1)) / base.drawMist);
assert.equal(busy.draws, 2 * draws);
const gas = BigInt(400) * receiptNetMist + BigInt(2 * draws) * drawNetMist;
assert.equal(busy.gasMist, gas);
assert.equal(busy.suiDepositMist, gas + gas / BigInt(10) + BigInt(2) * base.floatMist);
const withData = costs.estimate({ ...base, dataBytesPerDeviceMonth: 1 << 20 }, SF054);
const one = costs.blobCostFrost(1 << 20, 2);
assert.equal(withData.dataFrost, BigInt(1000) * (one.storage + one.write));
const daily = costs.estimate({ ...base, dataBytesPerDeviceMonth: 1 << 20, dataUploadsPerDeviceMonth: 30 }, SF054);
const batch = costs.blobCostFrost(Math.ceil((1 << 20)/30), 2);
assert.equal(daily.dataFrost, BigInt(30000) * (batch.storage + batch.write));
assert(daily.dataFrost > withData.dataFrost, "daily uploads each pay their own fixed overhead");
assert.throws(() => costs.estimate({ ...base, dataBytesPerDeviceMonth: 1, dataUploadsPerDeviceMonth: 0 }), /archive upload/);
assert.throws(() => costs.estimate({ ...base, devices: -1 }), /devices/);
assert.throws(() => costs.estimate({ ...base, storageEpochs: 54 }), /storage epochs/);
// Logs kept past one Walrus purchase are renewed: data storage scales with the whole retention period.
{
  const withData = { ...base, dataBytesPerDeviceMonth: 1 << 20, dataUploadsPerDeviceMonth: 5, storageEpochs: 53 };
  const once = costs.estimate(withData), twoYears = costs.estimate({ ...withData, dataRetentionEpochs: 730 });
  assert.ok(twoYears.dataFrost > once.dataFrost * 10n, 'two years of retention costs more than one purchase');
  assert.equal(twoYears.artifactFrost, once.artifactFrost, 'release storage is unchanged');
  assert.equal(costs.estimate({ ...withData, dataRetentionEpochs: 53 }).dataFrost, once.dataFrost);
  assert.throws(() => costs.estimate({ ...withData, dataRetentionEpochs: 2001 }), /data retention epochs/);
  assert.doesNotThrow(() => costs.estimate({ ...withData, devices: 10_000 }));
}
assert.throws(() => costs.estimate({ ...base, drawMist: BigInt(0) }), /draw/);
assert.equal(costs.runwayDays(BigInt(100), BigInt(50), 1), 2);
assert.equal(costs.runwayDays(BigInt(100), BigInt(0), 1), null);
assert.equal(costs.formatToken(BigInt(1_500_000_000)), "1.5");
assert.equal(costs.parseToken("1.5"), BigInt(1_500_000_000));
assert.throws(() => costs.parseToken("1.0000000001"), /decimal places/);
assert.throws(() => costs.parseToken("-1"), /positive/);
console.log("PASS: SF-054 scenario reproduced; draws, floats, headroom, data storage and input validation");

// ── Card funding without a server ──
assert.match(onramp.onrampProvider(undefined).reason, /Card funding is not enabled in this workspace/);
assert.match(onramp.onrampProvider("sk_live_secret").reason, /payment-provider configuration is invalid/);
const provider = onramp.onrampProvider("12345").provider;
const wallet = "0x" + "a".repeat(64);
const url = new URL(onramp.checkoutUrl(provider, wallet, "WAL", "12.5"));
assert.equal(url.origin + url.pathname, "https://onramp.money/main/buy/");
assert.deepEqual(Object.fromEntries(url.searchParams), { appId: "12345", walletAddress: wallet, coinCode: "wal", network: "sui", coinAmount: "12.5" });
assert.throws(() => onramp.checkoutUrl(provider, "0x1", "SUI", "1"), /full Sui wallet address/);
assert.throws(() => onramp.checkoutUrl(provider, wallet, "SUI", "0"), /positive amount/);
const pending = { address: wallet, asset: "SUI", amount: "1", startBalance: "100", startedAt: 1_000 };
assert.deepEqual(onramp.purchaseStatus(pending, BigInt(100), 2_000), { state: "waiting" });
assert.deepEqual(onramp.purchaseStatus(pending, BigInt(160), 2_000), { state: "arrived", received: BigInt(60) });
// A spent-down wallet is not a purchase; an unseen one times out as unconfirmed, not as exhaustion.
assert.deepEqual(onramp.purchaseStatus(pending, BigInt(90), 2_000), { state: "waiting" });
assert.deepEqual(onramp.purchaseStatus(pending, BigInt(100), 1_000 + onramp.PURCHASE_TIMEOUT_MS + 1), { state: "unconfirmed" });
assert.match(onramp.FEE_NOTES.service, /no service fee/);
// The SUI (/ and /budget) and WAL (storage panel) checkouts persist separately: a
// reload restores each panel's own record only, and starting or dismissing one
// never touches the other (a WAL record is never judged against SUI).
const store = new Map();
const browser = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const walPurchase = { address: wallet, asset: "WAL", amount: "5", startBalance: "0", startedAt: 1_000 };
onramp.savePurchase(browser, "testnet", walPurchase);
assert.equal(onramp.loadPurchase(browser, "testnet", wallet, "SUI"), null);
assert.deepEqual(onramp.loadPurchase(browser, "testnet", wallet, "WAL"), walPurchase);
assert.equal(onramp.loadPurchase(browser, "mainnet", wallet, "WAL"), null);
assert.equal(onramp.loadPurchase(browser, "testnet", "0x" + "f".repeat(64), "WAL"), null);
// Cancelled WAL checkout, SUI balance already positive: the WAL panel still sees no WAL, timing out as unconfirmed.
assert.deepEqual(onramp.purchaseStatus(onramp.loadPurchase(browser, "testnet", wallet, "WAL"), BigInt(0), 1_000 + onramp.PURCHASE_TIMEOUT_MS + 1), { state: "unconfirmed" });
onramp.savePurchase(browser, "testnet", pending);
assert.deepEqual(onramp.loadPurchase(browser, "testnet", wallet, "WAL"), walPurchase);
assert.deepEqual(onramp.loadPurchase(browser, "testnet", wallet, "SUI"), pending);
onramp.clearPurchase(browser, "testnet", wallet, "SUI");
assert.equal(onramp.loadPurchase(browser, "testnet", wallet, "SUI"), null);
assert.deepEqual(onramp.loadPurchase(browser, "testnet", wallet, "WAL"), walPurchase);
onramp.clearPurchase(browser, "testnet", wallet, "WAL");
assert.equal(store.size, 0);
// A record under the wrong key or malformed is ignored rather than misreported.
store.set(onramp.purchaseKey("testnet", wallet, "SUI"), JSON.stringify(walPurchase));
assert.equal(onramp.loadPurchase(browser, "testnet", wallet, "SUI"), null);
for (const bad of ["{", JSON.stringify({ ...pending, startBalance: "-1" }), JSON.stringify({ ...pending, startedAt: "x" })]) {
  store.set(onramp.purchaseKey("testnet", wallet, "SUI"), bad);
  assert.equal(onramp.loadPurchase(browser, "testnet", wallet, "SUI"), null);
}
const cardFunding = fs.readFileSync(path.join(root, "dapp/src/components/FleetBudget.tsx"), "utf8");
assert.doesNotMatch(cardFunding, /localStorage\.(getItem|setItem|removeItem)/);
assert.match(cardFunding, /coinType\(pending!\.asset\)/);
console.log("PASS: hosted checkout URL with public app ID only; purchases count only on arrival, fail separately and are tracked per asset");

// ── Transactions ──
const sender = "0x" + "1".repeat(64), budgetId = "0x" + "b".repeat(64), capId = "0x" + "c".repeat(64), deviceId = "0x" + "d".repeat(64);
const fns = (tx) => tx.getData().commands.filter((c) => c.$kind === "MoveCall").map((c) => `${c.MoveCall.module}::${c.MoveCall.function}`);
assert.ok(budget.budgetSupported());
const accountId = "0x" + "e".repeat(64);
assert.deepEqual(fns(budget.buildRegisterAndEnrollTx("Pi", wallet, "aarch64", sender, { budgetId, capId, floatMist: BigInt(5), reserveMist: BigInt(10) })),
  ["device_registry::register_device", "device_cap::issue_cap", "device_registry::activate_device", "fleet_budget::enroll_device"]);
assert.deepEqual(fns(budget.buildRegisterAndEnrollTx("Pi", wallet, "aarch64", sender)),
  ["device_registry::register_device", "device_cap::issue_cap", "device_registry::activate_device"]);
assert.deepEqual(fns(budget.buildCreateBudgetTx(BigInt(10), budget.DEFAULT_LIMITS, BigInt(2), sender)), ["fleet_budget::new_limits", "fleet_budget::create"]);
assert.deepEqual(fns(budget.buildDepositTx(budgetId, capId, BigInt(1))), ["fleet_budget::deposit"]);
assert.deepEqual(fns(budget.buildWithdrawTx(budgetId, capId, BigInt(1), sender)), ["fleet_budget::withdraw"]);
assert.deepEqual(fns(budget.buildSetPausedTx(budgetId, capId, true)), ["fleet_budget::set_paused"]);
assert.deepEqual(fns(budget.buildFundDeviceTx(budgetId, capId, accountId, BigInt(1))), ["fleet_budget::fund_device"]);
assert.deepEqual(fns(budget.buildSetDeviceSuspendedTx(budgetId, capId, accountId, true)), ["fleet_budget::set_device_suspended"]);
assert.deepEqual(fns(budget.buildFundReserveTx(budgetId, capId, accountId, BigInt(1))), ["fleet_budget::fund_reserve"]);
assert.deepEqual(fns(budget.buildReclaimReserveTx(budgetId, capId, accountId, BigInt(1))), ["fleet_budget::reclaim_reserve"]);
assert.deepEqual(fns(budget.buildRemoveDeviceTx(budgetId, capId, accountId)), ["fleet_budget::remove_device"]);
const namedFleet = { id: deviceId, customerId: capId };
assert.throws(() => budget.buildRemoveDeviceTx(budgetId, capId, accountId, namedFleet, deviceId), /Connect the wallet/);
const removal = budget.buildRemoveDeviceTx(budgetId, capId, accountId, namedFleet, deviceId, sender).getData();
assert.equal(removal.commands[0].MoveCall.module, "customer");
assert.equal(removal.commands[0].MoveCall.function, "remove_device");
assert.deepEqual(removal.commands[1].TransferObjects.objects, [{ Result: 0, $kind: "Result" }]);
const recipient = removal.commands[1].TransferObjects.address.Input;
assert.deepEqual(removal.inputs[recipient].Pure.bytes, bcs.Address.serialize(sender).toBase64());

assert.deepEqual(fns(budget.buildEnrollDeviceTx(budgetId, capId, deviceId, BigInt(1), BigInt(2))), ["fleet_budget::enroll_device"]);
assert.throws(() => budget.buildFundReserveTx(budgetId, capId, accountId, BigInt(0)), /positive/);
// Owner account changes name the account and only read the budget.
const inputs = (tx) => tx.getData().inputs.map((input) => input.UnresolvedObject?.objectId ?? input.$kind);
assert.ok(inputs(budget.buildSetDeviceSuspendedTx(budgetId, capId, accountId, true)).includes(accountId));
// The reserve: two allowances, at most what the budget holds after the float.
assert.equal(budget.defaultReserve(budget.DEFAULT_LIMITS, BigInt(10_000_000_000), BigInt(60_000_000)), budget.DEFAULT_LIMITS.periodAllowance * BigInt(2));
assert.equal(budget.defaultReserve(budget.DEFAULT_LIMITS, BigInt(100_000_000), BigInt(60_000_000)), BigInt(40_000_000));
assert.equal(budget.defaultReserve(budget.DEFAULT_LIMITS, BigInt(10), BigInt(60_000_000)), BigInt(0));
assert.throws(() => budget.buildDepositTx(budgetId, capId, BigInt(0)), /positive/);
assert.throws(() => budget.validateLimits({ ...budget.DEFAULT_LIMITS, periodMs: BigInt(0) }), /period/);
assert.throws(() => budget.validateLimits({ ...budget.DEFAULT_LIMITS, floatCap: budget.DEFAULT_LIMITS.periodAllowance + BigInt(1) }), /float cap/);
// Every call the builders make is in the reviewed ABI.
for (const name of ["create", "deposit", "withdraw", "enroll_device", "draw_gas", "set_paused", "fund_device", "fund_reserve", "reclaim_reserve", "remove_device"]) {
  assert.ok(protocol.modules.fleet_budget.functions[name], `fleet_budget::${name} is in the reviewed ABI`);
}
// draw_gas reads the fleet budget and writes only the device's own account.
assert.deepEqual(protocol.modules.fleet_budget.functions.draw_gas.parameters.slice(0, 2),
  ["&sui_edge::fleet_budget::FleetBudget", "&mut sui_edge::fleet_budget::GasAccount"]);
console.log("PASS: registration enrolls atomically with its float and reserve; owner budget and account transactions use the reviewed encoders");

// ── Storage and the swap route ──
assert.match(budget.storageConfig("testnet", undefined).reason, /Storage funding is not enabled in this workspace/);
assert.match(budget.storageConfig("mainnet", "0x5").reason, /pinned Walrus Testnet/);
const storage = budget.storageConfig("testnet", "0x5").config;
assert.equal(budget.swapRoute("testnet").route, "testnet-exchange");
assert.match(budget.swapRoute("mainnet").explanation, /Buy WAL directly/);
const exchange = storage.walrus.exchange.objects[0];
assert.deepEqual(fns(budget.buildCreateStorageTx(storage, budgetId, capId, budget.DEFAULT_QUOTA)), ["fleet_storage::new_quota", "fleet_storage::create"]);
assert.throws(() => budget.buildCreateStorageTx(storage, budgetId, capId, { ...budget.DEFAULT_QUOTA, uploadsPerPeriod: BigInt(0) }), /positive/);
assert.deepEqual(fns(budget.buildSwapAndDepositWalTx(storage, exchange, "0x7", budgetId, capId, BigInt(1000), BigInt(990))),
  ["wal_exchange::exchange_all_for_wal", "fleet_storage::deposit_wal_at_least"]);
// SUI only: swap, deposit with its minimum and buy the storage in one transaction.
assert.deepEqual(fns(budget.buildSwapAndDepositWalTx(storage, exchange, "0x7", budgetId, capId, BigInt(1000), BigInt(990), { addBytes: BigInt(1 << 20), endEpoch: 12 })),
  ["wal_exchange::exchange_all_for_wal", "fleet_storage::deposit_wal_at_least", "fleet_storage::refill_pool"]);
assert.throws(() => budget.buildSwapAndDepositWalTx(storage, "0x99", "0x7", budgetId, capId, BigInt(1000), BigInt(990)), /pinned exchange/);
assert.throws(() => budget.buildSwapAndDepositWalTx(storage, exchange, "0x7", budgetId, capId, BigInt(1000), BigInt(0)), /positive minimum/);
assert.deepEqual(fns(budget.buildRefillPoolTx(storage, "0x7", budgetId, capId, { addBytes: BigInt(1 << 20), endEpoch: 12 })), ["fleet_storage::refill_pool"]);
assert.throws(() => budget.buildRefillPoolTx(storage, "0x7", budgetId, capId, { addBytes: BigInt(-1), endEpoch: 12 }), /non-negative/);
// Refill plans, as fleet_storage::refill_pool applies them (Move tests cover the contract side).
const MiB = BigInt(1 << 20), price = BigInt(100);
const pool = (poolSize, startEpoch, endEpoch) => ({ poolSize, startEpoch, endEpoch });
// No storage yet: buy for the epochs from now.
assert.deepEqual(budget.planRefill(undefined, 10, MiB, 2, price), { endEpoch: 12, poolSize: MiB, startEpoch: 10, droppedBytes: BigInt(0), cost: BigInt(200) });
// A partly used pool after its first epoch: keep the unused bytes, extend them, add the new ones over [now, end).
assert.deepEqual(budget.planRefill(pool(MiB, 8, 12), 10, MiB, 4, price), { endEpoch: 14, poolSize: BigInt(2) * MiB, startEpoch: 10, droppedBytes: BigInt(0), cost: BigInt(200 + 400) });
// A refill cannot shorten the pool: the end is raised to the pool's.
assert.equal(budget.planRefill(pool(MiB, 8, 20), 10, MiB, 2, price).endEpoch, 20);
// Only adding space, through the pool's end.
assert.equal(budget.planRefill(pool(MiB, 8, 20), 10, MiB, 2, price).cost, BigInt(1000));
// An expired pool is replaced; its unused bytes are dropped.
assert.deepEqual(budget.planRefill(pool(BigInt(3) * MiB, 4, 9), 10, MiB, 3, price), { endEpoch: 13, poolSize: MiB, startEpoch: 10, droppedBytes: BigInt(3) * MiB, cost: BigInt(300) });
assert.throws(() => budget.planRefill(pool(MiB, 4, 9), 10, BigInt(0), 3, price), /none left/);
assert.throws(() => budget.planRefill(undefined, 10, MiB, 0, price), /at least one epoch/);
assert.deepEqual(fns(budget.buildDepositWalTx(storage, "0x7", budgetId, capId, BigInt(5))), ["fleet_storage::deposit_wal"]);
assert.deepEqual(fns(budget.buildWithdrawWalTx(storage, "0x7", budgetId, capId, BigInt(5), sender)), ["fleet_storage::withdraw_wal"]);
assert.equal(budget.storageCost(BigInt(1), 2, BigInt(100)), BigInt(200));
assert.equal(budget.storageCost(BigInt((1 << 20) + 1), 3, BigInt(100)), BigInt(600));
assert.equal(budget.minWalOut(BigInt(1000), { wal: BigInt(1), sui: BigInt(1) }, 100), BigInt(990));
assert.throws(() => budget.minWalOut(BigInt(1), { wal: BigInt(1), sui: BigInt(0) }, 0), /Invalid/);
console.log("PASS: storage only on the pinned Walrus Testnet build; create, fund (SUI swap with an on-chain minimum, or direct WAL), refill at any epoch and withdraw use fleet_storage");

// ── Reads and alerts ──
const limits = { float_cap: "60", period_ms: "1000", period_allowance: "100", max_draws_per_period: "3", min_draw_interval_ms: "0" };
const raw = (extra) => fleet_budget_GasAccountBcs.serialize({ id: accountId, budget_id: budgetId, device_id: deviceId, owner_cap_id: capId,
  reserve: { value: "500" }, limits, suspended: false, closed: false, period_start_ms: "0", drawn_in_period: "0", draws_in_period: "0",
  last_draw_ms: "0", total_drawn: "60", enrolled_at_ms: "1", ...extra }).toBytes();
async function reads() {
  const accountType = `${manifest.call_package_id}::fleet_budget::GasAccount`;
  // The budget indexes the account's ID; the account is its own shared object.
  const client = (type, bytes, index = "0x2::object::ID") => ({
    getDynamicField: async () => ({ dynamicField: { value: { type: index, bcs: bcs.Address.serialize(accountId).toBytes() } } }),
    getObject: async ({ objectId }) => { assert.equal(objectId, accountId); return { object: { objectId, type, content: bytes } }; },
  });
  const account = await budget.fetchAccount(client(accountType, raw({ drawn_in_period: "40", draws_in_period: "1" })), budgetId, deviceId);
  assert.equal(account.accountId, accountId);
  assert.equal(account.drawnInPeriod, BigInt(40));
  assert.equal(account.reserve, BigInt(500));
  assert.equal(account.limits.floatCap, BigInt(60));
  await assert.rejects(budget.fetchAccount(client(`0x9::fleet_budget::GasAccount`, raw({})), budgetId, deviceId), /Unexpected GasAccount type/);
  await assert.rejects(budget.fetchAccount(client(accountType, raw({}), "0x2::object::UID"), budgetId, deviceId), /device index/);
  await assert.rejects(budget.fetchAccount(client(accountType, raw({ device_id: "0x" + "9".repeat(64) })), budgetId, deviceId), /another budget or device/);
  await assert.rejects(budget.fetchAccount(client(accountType, raw({ budget_id: "0x" + "9".repeat(64) })), budgetId, deviceId), /another budget or device/);
  const view = { id: budgetId, capId, version: BigInt(1), balance: BigInt(1000), paused: false, defaultLimits: budget.DEFAULT_LIMITS,
    lowBalanceThreshold: BigInt(100), deviceCount: BigInt(4), totalDeposited: BigInt(0), totalWithdrawn: BigInt(0), totalPaid: BigInt(0),
    totalAllocated: BigInt(0), totalReclaimed: BigInt(0) };
  const acct = (id, drawn, drawsInPeriod, extra = {}) => ({ accountId, deviceId: id, ownerCapId: capId, reserve: BigInt(500), limits: { floatCap: BigInt(60), periodMs: BigInt(1000),
    periodAllowance: BigInt(100), maxDrawsPerPeriod: BigInt(3), minDrawIntervalMs: BigInt(0) }, suspended: false, periodStartMs: BigInt(0),
    drawnInPeriod: BigInt(drawn), drawsInPeriod: BigInt(drawsInPeriod), lastDrawMs: BigInt(1), totalDrawn: BigInt(drawn), enrolledAtMs: BigInt(0), ...extra });
  const quiet = [acct("0xa1", 10, 1), acct("0xa2", 10, 1), acct("0xa3", 0, 0)];
  assert.deepEqual(budget.budgetAlerts(view, quiet, BigInt(5), null), []);
  const atLimit = budget.budgetAlerts(view, [...quiet, acct("0xa4", 100, 2)], BigInt(5), null);
  assert.deepEqual(atLimit.map((a) => a.deviceId), ["0xa4"]);
  assert.match(atLimit[0].text, /period limit/);
  const anomalous = budget.budgetAlerts(view, [...quiet, acct("0xa5", 60, 2)], BigInt(5), null);
  assert.deepEqual(anomalous.map((a) => a.deviceId), ["0xa5"]);
  assert.match(anomalous[0].text, /far more/);
  // Device reserves running low or empty.
  const reserves = budget.budgetAlerts(view, [...quiet, acct("0xa6", 0, 0, { reserve: BigInt(99) }), acct("0xa7", 0, 0, { reserve: BigInt(0) })], BigInt(5), null);
  assert.deepEqual(reserves.map((a) => [a.deviceId, a.severity]), [["0xa6", "warning"], ["0xa7", "critical"]]);
  assert.match(reserves[1].text, /reserve is empty/);
  // A new period clears usage; suspended devices are already handled.
  assert.deepEqual(budget.budgetAlerts(view, [...quiet, acct("0xa4", 100, 3)], BigInt(1000), null), []);
  assert.deepEqual(budget.budgetAlerts(view, [...quiet, acct("0xa4", 100, 3, { suspended: true })], BigInt(5), null), []);
  const empty = budget.budgetAlerts({ ...view, balance: BigInt(0), paused: true }, [], BigInt(5), 1);
  assert.deepEqual(empty.map((a) => a.severity), ["warning", "critical", "critical"]);
  assert.match(budget.budgetAlerts({ ...view, balance: BigInt(50) }, [], BigInt(5), 5)[0].text, /low-balance threshold/);
  assert.match(budget.budgetAlerts(view, [], BigInt(5), 5)[0].text, /5.0 days/);
  // Storage alerts: no space, no WAL, expiring and expired pool.
  const sv = { id: "0x7", version: BigInt(1), poolSize: BigInt(0), startEpoch: 3, endEpoch: 5, walBalance: BigInt(0), defaultQuota: budget.DEFAULT_QUOTA,
    blobCount: BigInt(0), totalEncodedBytes: BigInt(0), totalWriteFees: BigInt(0) };
  assert.match(budget.storageAlerts(sv, 4)[0].text, /^Storage budget holds no prepaid space/);
  assert.match(budget.storageAlerts(sv, 4)[1].text, /^Storage budget holds no WAL/);
  assert.deepEqual(budget.storageAlerts(sv, 4).map((a) => a.severity), ["warning", "warning", "critical"]);
  assert.deepEqual(budget.storageAlerts({ ...sv, poolSize: BigInt(1), walBalance: BigInt(1) }, 2), []);
  assert.match(budget.storageAlerts({ ...sv, poolSize: BigInt(1), walBalance: BigInt(1) }, 5)[0].text, /expired.*refill the pool/);
}

// ── Fleet-paid uploads, against a stubbed Walrus client ──
async function uploads() {
  const walrusSdk = appRequire("@mysten/walrus");
  const target = { config: storage, storageId: "0x" + "7".repeat(64), budgetId, capId };
  const blobObjectId = "0x" + "f".repeat(64);
  const encoded = { blobId: walrusSdk.blobIdFromInt(BigInt(123456789)), rootHash: bcs.u256().serialize(BigInt(42)).toBytes(), metadata: { V1: {} }, sliversByNode: [[], []] };
  const Registered = bcs.struct("FleetUploadRegistered", { storage_id: bcs.Address, blob_object_id: bcs.Address, blob_id: bcs.u256(), size: bcs.u64(),
    encoded_size: bcs.u64(), write_fee: bcs.u64(), end_epoch: bcs.u32(), pool_size: bcs.u64(), wal_balance: bcs.u64() });
  const event = (storageId, blobId) => ({ eventType: `${storage.packageId}::fleet_storage::FleetUploadRegistered`, bcs: Registered.serialize({ storage_id: storageId,
    blob_object_id: blobObjectId, blob_id: blobId, size: "5", encoded_size: "65000000", write_fee: "20000", end_epoch: 9, pool_size: "1", wal_balance: "2" }).toBytes() });
  function stub({ packageId = storage.walrus.walrusPackage, events = [event(target.storageId, BigInt(123456789))] } = {}) {
    const calls = [];
    const walrusClient = {
      systemObject: async () => ({ id: storage.walrus.system, package_id: packageId }),
      systemState: async () => ({ committee: { n_shards: 1000, members: Array.from({ length: 10 }, () => ({weight:100})), epoch: 7 } }),
      encodeBlob: async (bytes) => { calls.push(["encode", bytes.length]); return encoded; },
      writeEncodedBlobToNodes: async (options) => { calls.push(["write", options.objectId, options.deletable]); return ["c1", "c2"]; },
      certificateFromConfirmations: async (options) => { calls.push(["certificate", options.blobObjectId]); return { signature: new Uint8Array([1]), signers: Array.from({length:7},(_,i)=>i), serializedMessage: new Uint8Array([2]) }; },
    };
    const client = { $extend: () => ({ walrus: walrusClient }) };
    const execute = async (tx) => { const names = fns(tx); calls.push(["execute", ...names]); return { digest: "d", events: names.includes("fleet_storage::register_fleet_blob") ? events : [] }; };
    return { client, execute, calls };
  }
  const upload = load("lib/fleet-upload.ts");
  const upgradedTarget = { ...target, config: { ...target.config, packageId: '0x' + 'a'.repeat(64), storageOrigin: storage.packageId } };
  assert.equal(upload.registeredBlob([event(target.storageId, 123456789n)], upgradedTarget, 123456789n).blobObjectId, blobObjectId);
  const ok = stub();
  const info = await upload.uploadToFleetStorage(ok.client, target, new Uint8Array(5), ok.execute);
  assert.deepEqual(ok.calls, [["encode", 5], ["execute", "fleet_storage::register_fleet_blob"], ["write", blobObjectId, false],
    ["certificate", blobObjectId], ["execute", "fleet_storage::certify_blob"]]);
  assert.deepEqual(info, { blobId: encoded.blobId, blobObjectId, endEpoch: 9, costFrost: BigInt(20000), owner: "fleet", alreadyCertified: false });
  // The live Walrus package must be the pinned one: nothing is registered otherwise.
  const moved = stub({ packageId: "0x" + "5".repeat(64) });
  await assert.rejects(upload.uploadToFleetStorage(moved.client, target, new Uint8Array(5), moved.execute), /not the pinned/);
  assert.deepEqual(moved.calls, []);
  // Without this storage's event for this blob in the confirmed effects, no sliver is written.
  for (const events of [[], [event("0x" + "8".repeat(64), BigInt(123456789))], [event(target.storageId, BigInt(1))]]) {
    const missing = stub({ events });
    await assert.rejects(upload.uploadToFleetStorage(missing.client, target, new Uint8Array(5), missing.execute), /without a fleet upload event/);
    assert.deepEqual(missing.calls.map((c) => c[0]), ["encode", "execute"]);
  }
  // A failed sliver write or certification stops before success is reported.
  const underweight = stub();
  const originalWalrus=underweight.client.$extend().walrus;
  underweight.client.$extend=()=>({walrus:{...originalWalrus,certificateFromConfirmations:async()=>({signature:new Uint8Array([1]),signers:[0,1],serializedMessage:new Uint8Array([2])})}});
  await assert.rejects(upload.uploadToFleetStorage(underweight.client,target,new Uint8Array(5),underweight.execute),/shard-weight/);
  assert(!underweight.calls.some(c=>c.includes('fleet_storage::certify_blob')),'underweight certificate must fail before asking wallet to certify');
  const failing = stub();
  const write = failing.client.$extend().walrus;
  failing.client.$extend = () => ({ walrus: { ...write, writeEncodedBlobToNodes: async () => { throw new Error("NotEnoughBlobConfirmationsError"); } } });
  await assert.rejects(upload.uploadToFleetStorage(failing.client, target, new Uint8Array(5), failing.execute), /NotEnoughBlobConfirmations/);
  assert.deepEqual(upload.signersToBitmap([0, 9], 10), new Uint8Array([1, 2]));
  assert.throws(() => upload.signersToBitmap([10], 10), /not in the committee/);
  // walrus.ts uses the fleet store as the only path when one is given.
  const walrusLib = load("lib/walrus.ts");
  const stored = [];
  const result = await walrusLib.uploadArtifact(new File([new Uint8Array(7)], "a.bin"), sender, { kind: "public" }, undefined,
    async (body) => { stored.push(body.length); return info; });
  assert.deepEqual(stored, [7]);
  assert.equal(result.storage.owner, "fleet");
  assert.equal(walrusLib.renewalCommand(info), null);
  assert.deepEqual(walrusLib.storageWarnings(info), []);
}
reads().then(() => console.log("PASS: account reads follow the budget index and verify the account's type, budget and device; reserve, at-limit, anomalous, low, empty, paused, runway and storage alerts"))
  .then(uploads).then(() => console.log("PASS: fleet-paid uploads check the pinned Walrus package, need the registration event, write slivers to the registered blob and certify it; failures stop without success"),
  (error) => { console.error(error); process.exit(1); });

{
  const { MEASURED, netMist } = costs;
  const SF054 = { ...costs.MAINNET_QUOTE, referenceGasPrice: MEASURED.referenceGasPrice };
  const estimate = (input) => costs.estimate(input, SF054);
  const at = (effects) => netMist(effects, MEASURED.referenceGasPrice);
  const fleetData = { initialHealthNetMist: at(MEASURED.fleetData.initialHealth), recurringHealthNetMist: at(MEASURED.fleetData.recurringHealth), archiveNetMist: at(MEASURED.fleetData.archive) };
  const records = JSON.parse(fs.readFileSync(path.join(root, 'docs/validation/sf082-device-effects.json'), 'utf8')).transactions;
  const health = records.filter(r => r.health_seq);
  assert.equal(fleetData.initialHealthNetMist, BigInt(health.find(r => r.health_seq === 1).net_gas_mist));
  // Recurring: the upper median of every recorded recurring report (the maximum includes one-time object growth).
  const recurringNets = health.filter(r => r.health_seq > 1).map(r => r.net_gas_mist).sort((x, y) => x - y);
  assert.equal(fleetData.recurringHealthNetMist, BigInt(recurringNets[Math.floor(recurringNets.length / 2)]));
  // Each recorded transaction's effects, not only its net, match the measured breakdowns.
  const effects = (r) => ({ computation: BigInt(r.gas.computationCost), storage: BigInt(r.gas.storageCost), rebate: BigInt(r.gas.storageRebate) });
  assert.deepEqual(MEASURED.fleetData.initialHealth, effects(health.find(r => r.health_seq === 1)));
  const recurring = health.filter(r => r.health_seq > 1);
  assert.deepEqual(MEASURED.fleetData.recurringHealth, effects(recurring.find(r => r.net_gas_mist === recurringNets[Math.floor(recurringNets.length / 2)])));
  const native = JSON.parse(fs.readFileSync(path.join(root, 'docs/validation/sf082-testnet-native.json'), 'utf8'));
  assert.equal(fleetData.archiveNetMist, native.native_transactions.filter(r => r.label.startsWith('periodic-')).reduce((sum, r) => sum + BigInt(r.net_gas_mist), 0n));
  assert.deepEqual(MEASURED.fleetData.archive, native.native_transactions.filter(r => r.label.startsWith('periodic-')).map(effects));
  const base = { devices: 1, months: 1, receiptsPerDeviceMonth: 0, anchorsPerDeviceMonth: 0, releasesPerMonth: 0, artifactBytes: 0, dataBytesPerDeviceMonth: 0, storageEpochs: 3, floatMist: 100000000000n, drawMist: 50000000n, marginPercent: 0 };
  const first = estimate({ ...base, healthSummariesPerDeviceMonth: 1 });
  assert.equal(first.gasMist, fleetData.initialHealthNetMist);
  assert.equal(estimate({ ...base, healthSummariesPerDeviceMonth: 2 }).gasMist, fleetData.initialHealthNetMist + fleetData.recurringHealthNetMist);
  const daily = estimate({ ...base, serverlessData: true, dataBytesPerDeviceMonth: 64 * 1024 * 1024, dataUploadsPerDeviceMonth: 30 });
  assert.equal(daily.deviceTransactions, 90); assert.equal(daily.gasMist, 30n * fleetData.archiveNetMist);
  assert.equal(estimate({ ...base, serverlessData: true, dataUploadsPerDeviceMonth: 30 }).deviceTransactions, 0, 'empty periodic logs need no blob');
  console.log('SF082 estimate reproduces measured first/recurring health and all three archive transaction costs');
}

// Keyed v3 protection projects archive growth without the obsolete slot cap.
{
  const capacity = costs.protectedArchiveCapacity;
  assert.deepEqual(capacity(0, 10, 30, 4), { existing: 0, planned: 1200 });
  assert.deepEqual(capacity(10000, 1000, 30, 1), { existing: 10000, planned: 30000 });
  assert.deepEqual(capacity(10000, 0, 30, 1), { existing: 10000, planned: 0 });
  assert.throws(() => capacity(-1, 1, 30, 1), /existing protected/);
  const plan = costs.estimate({ ...base, devices: 10, months: 4, serverlessData: true,
    dataBytesPerDeviceMonth: 1024, dataUploadsPerDeviceMonth: 30, existingProtectedBlobs: 100, marginPercent: 1000 });
  assert.equal(plan.protectedCapacity.existing, 100);
  assert.equal(plan.protectedCapacity.planned, 1200); // projection has no obsolete fleet slot cap
  assert.equal(costs.estimate(base).protectedCapacity, undefined);
  console.log('PASS: archive growth above 1024 records and deposit-independent projections');
}

// Render the actual manager with failed/loading account reads. Fleet-wide
// containment must remain available, without stale totals or false enrollment.
{
  const ts = appRequire('typescript');
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(root, 'dapp/src/components/FleetBudget.tsx'), 'utf8');
  const manager = source.slice(source.indexOf('export function BudgetManager()'), source.indexOf('/** The live Walrus epoch'));
  const compiled = ts.transpileModule(manager, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const view = { id: 'budget', capId: 'cap', balance: 100n, defaultLimits: budget.DEFAULT_LIMITS,
    lowBalanceThreshold: 0n, totalDeposited: 100n, totalWithdrawn: 0n, totalPaid: 0n, totalAllocated: 0n, totalReclaimed: 0n };
  const stale = [{ reserve: 999n, limits: budget.DEFAULT_LIMITS, periodStartMs: 0n, drawnInPeriod: 0n, drawsInPeriod: 0n }];
  for (const paused of [false, true]) for (const query of [
    { error: new Error('Incomplete account batch') },
    { error: new Error('Device index mismatch'), data: stale },
    { data: undefined },
  ]) {
    const sandbox = { exports: {}, require: appRequire, ...budget, formatStorageQueryError: load('lib/storage-errors.ts').formatStorageQueryError, runwayDays: costs.runwayDays, NETWORK: 'fixture',
      useFleetSelection: () => ({}), useCurrentAccount: () => ({ address: 'owner' }), useCurrentClient: () => ({}),
      useFleetBudget: () => ({ budget: { ...view, paused } }),
      useDevices: () => ({ isSuccess: true, data: [{ objectId: 'device', ownerCapId: 'cap', name: 'Pi' }] }),
      useSubmit: () => ({ submit: () => {}, pending: false }), useState: () => ['', () => {}],
      useFleetTransaction: () => ({ mutateAsync: async () => { throw Error('unexpected approval'); } }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }), useDAppKit: () => ({}),
      useRef: value => ({ current: value }),
      useQuery: () => query, sui: (value) => `${value} SUI`,
    };
    vm.runInNewContext(compiled, sandbox);
    const html = appRequire('react-dom/server').renderToStaticMarkup(sandbox.exports.BudgetManager());
    assert.ok(html.includes(paused ? 'Resume all devices' : 'Pause all devices'));
    assert.ok(html.includes('Withdraw unallocated funds'));
    assert.ok(html.includes('Deposited 100 SUI'));
    assert.match(html, /<button[^>]*disabled=""[^>]*>Enroll all unenrolled devices<\/button>/);
    assert.ok(html.includes(query.error ? 'Budget accounts could not be loaded' : 'Loading budget accounts'));
    for (const hidden of ['<table', 'not enrolled', 'Enroll with float', '999 SUI', 'No draws this period', 'days left', '<ul']) {
      assert.ok(!html.includes(hidden), `unavailable account data must not render ${hidden}`);
    }
  }
  console.log('PASS: budget pause/resume and withdrawal survive failed, stale-error and loading account queries without misleading account UI');
}

// Both registration error handlers must survive integration with entitlement checks.
const { registrationFailure } = load('lib/customer-entitlements.ts');
assert.match(registrationFailure(budget.enrollmentError(Error('MoveAbort in fleet_budget::pay, abort code: 11'))), /no longer has enough SUI/);
assert.match(registrationFailure(budget.enrollmentError(Error('MoveAbort in customer::register_device, abort code: 2'))), /upgrade it on Billing/);

// Get started renders an honest enrollment preview even for a newly empty budget.
const React = appRequire('react');
const { renderToStaticMarkup } = appRequire('react-dom/server');
const { BudgetEnrollment } = load('components/BudgetEnrollment.tsx');
for (const [balance, available] of [[0n, false], [59_999_999n, false], [60_000_000n, true], [560_000_000n, true]]) {
  const view = { balance, defaultLimits: budget.DEFAULT_LIMITS };
  const html = renderToStaticMarkup(React.createElement(BudgetEnrollment, { budget: view, selected: true, onChange() {} }));
  assert.equal(html.includes('checked=""'), available, `preselection for ${balance}`);
  assert.equal(html.includes('disabled=""'), !available, `disabled for ${balance}`);
  assert.equal(/href="\/billing\/?#funds"/.test(html), !available, 'insufficient preview links to funding');
  assert.equal(html.includes('needs at least 0.06 SUI'), !available);
  assert.equal(budget.canFundEnrollment(view), available);
}
const deselected = renderToStaticMarkup(React.createElement(BudgetEnrollment, {
  budget: { balance: 560_000_000n, defaultLimits: budget.DEFAULT_LIMITS }, selected: false, onChange() {},
}));
assert.ok(!deselected.includes('checked=""'), 'respect opting out of funding');
for (const message of [
  'MoveAbort(MoveLocation { module: ModuleId { name: Identifier("fleet_budget") }, function_name: Some("pay") }, 11)',
  'fleet_budget::pay abort code 11',
  'MoveAbort in fleet_budget::allocate, abort code: 11',
]) {
  assert.match(budget.enrollmentError(Error(message)), /no longer has enough SUI/);
  assert.doesNotMatch(budget.enrollmentError(Error(message)), /MoveAbort|abort code/);
}
for (const message of ['User rejected signing', 'fleet_budget::pay abort code 1', 'other_module abort code 11']) {
  assert.equal(budget.enrollmentError(Error(message)), message);
}
console.log('PASS: enrollment component empty/insufficient/exact/sufficient balance, opt-out, funding link and balance-race errors');
