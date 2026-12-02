// Test-only browser harness: actual dApp Kit/Wallet Standard/React hook.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createDAppKit, DAppKitProvider, useCurrentAccount } from "@mysten/dapp-kit-react";
import { ConnectButton } from "@mysten/dapp-kit-react/ui";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { bcs } from "@mysten/sui/bcs";
import { Transaction } from "@mysten/sui/transactions";
import { normalizeSuiAddress, toBase58 } from "@mysten/sui/utils";
import { dAppKit as kit } from "@/lib/dapp-kit";
import { selectionKey } from "@/lib/customer-fleets";
import { FleetSelectionProvider, FleetScope, onboardingRoute } from "@/hooks/useFleetSelection";
import { FleetSwitcher } from "@/components/FleetSwitcher";
import { FirstRun } from "@/components/FirstRun";
import { customer_CustomerBcs, customer_FleetBcs, customer_MembershipBcs, fleet_budget_FleetBudgetBcs } from "@/lib/fleet-protocol";
import { DeviceBcs } from "@/lib/move-bcs";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { manifestClient } from "../fixtures/manifest-client.ts";

const m = ACCEPTANCE_MANIFEST, address = normalizeSuiAddress("0xa"), digest = toBase58(new Uint8Array(32));
let reject = false, failEffects = false, chain = m.chain_identifier, signCalls = 0, gasBalance = "0", expired = false, epoch = 1n;
let budgetRace = false, budgetReady = false;
let hold = null, balanceFail = false, inventoryFail = false, registerOnSuccess = null, lagging = false;
// Executed registrations an indexing-lagged inventory read does not return yet.
const inventory = [], unindexed = [];
const account = { address, publicKey: new Uint8Array(32), chains: [`sui:${m.network}`], features: ["sui:signTransaction", "sui:signAndExecuteTransaction"] };
const listeners = new Set();
const wallet = {
  version: "1.0.0", name: "SuiFleet Acceptance Wallet", icon: "data:image/svg+xml;base64,PHN2Zy8+", chains: [`sui:${m.network}`], accounts: [account],
  features: {
    "enoki:getMetadata": { version: "1.0.0", getMetadata: () => ({ provider: "google" }) },
    "enoki:getSession": { version: "1.0.0", getSession: async () => ({ jwt: "fixture", maxEpoch: 1, expiresAt: expired ? 0 : Date.now() + 60000 }) },
    "sui:signTransaction": { version: "2.0.0", signTransaction: async () => { throw new Error("Not used in sign-and-execute acceptance"); } },
    "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
    "standard:disconnect": { version: "1.0.0", disconnect: async () => { listeners.forEach((fn) => fn({ accounts: [] })); } },
    "standard:events": { version: "1.0.0", on: (_, fn) => { listeners.add(fn); return () => listeners.delete(fn); } },
    "sui:signAndExecuteTransaction": { version: "2.0.0", signAndExecuteTransaction: async (input) => {
      signCalls++;
      if (input.chain !== `sui:${m.network}`) throw new Error("Wrong signing chain");
      if (reject) throw new Error("User rejected signing");
      if (budgetRace) throw new Error("MoveAbort: fleet_budget::pay abort code 11");
      if (hold) await hold.promise;
      const tx = Transaction.from(await input.transaction.toJSON());
      const effects = bcs.TransactionEffects.serialize({ V1: {
        status: failEffects ? { Failure: { InsufficientGas: true } } : { Success: true }, executedEpoch: "1",
        gasUsed: { computationCost: "1", storageCost: "1", storageRebate: "0", nonRefundableStorageFee: "0" },
        modifiedAtVersions: [], sharedObjects: [], transactionDigest: digest, created: [], mutated: [], unwrapped: [],
        deleted: [], unwrappedThenDeleted: [], wrapped: [], gasObject: [{ objectId: "0x1", version: "1", digest }, { AddressOwner: address }],
        eventsDigest: null, dependencies: [],
      } }).toBase64();
      const output = new Transaction(); output.setSender(address); output.setGasPayment([{ objectId: "0x1", version: "1", digest }]); output.setGasPrice(1); output.setGasBudget(1000000); output.transferObjects([output.gas], "0xb");
      if (!failEffects && registerOnSuccess) { (lagging ? unindexed : inventory).push(registerOnSuccess); registerOnSuccess = null; }
      return { digest, bytes: BufferlessBase64(await output.build()), signature: "fixture-signature", effects };
    } },
  },
};
function BufferlessBase64(bytes) { return btoa(String.fromCharCode(...bytes)); }
const client = kit.getClient();
// Only network responses are fixtures: dApp Kit and effect decoding are real.
const responses = manifestClient(m, () => chain);
client.ledgerService.getServiceInfo = async () => { const result = await responses.ledgerService.getServiceInfo(); result.response.epoch = epoch; return result; };
client.getBalance = async () => { if (balanceFail) throw new Error("Balance service unavailable"); return { balance: { balance: gasBalance } }; };
const customerId = normalizeSuiAddress("0xc2"), fleetId = normalizeSuiAddress("0xf0"), budgetId = normalizeSuiAddress("0xb0");
const customerType = (name) => `${m.type_origins[`customer::${name}`]}::customer::${name}`;
const queries = new QueryClient();
let administrator;
const deviceType = `${m.type_origins["device_registry::Device"]}::device_registry::Device`;
client.listOwnedObjects = async ({ type }) => {
  if (type === customerType("Membership") && administrator !== undefined) {
    const id = normalizeSuiAddress("0xc1");
    return { objects: [{ objectId: id, type, content: customer_MembershipBcs.serialize({ id, customer_id: customerId }).toBytes() }], hasNextPage: false };
  }
  if (inventoryFail) throw new Error("Inventory service unavailable");
  const objects = type === deviceType ? inventory.map((d) => ({ objectId: d.id, type: deviceType, content: DeviceBcs.serialize({
    id: d.id, name: d.name, device_address: d.address, arch: "aarch64", meta: { contents: [] }, registered_at: 1, schema_version: 1 }).toBytes() })) : [];
  return { objects, hasNextPage: false };
};
client.getObject = async (request) => {
  if (request.objectId === customerId) return { object: { type: customerType("Customer"), content: customer_CustomerBcs.serialize({
    id: customerId, version: 201, registry_id: m.shared_objects.registry.id, name: "Fixture customer",
    credentials: { contents: [{ key: address, value: administrator }] }, administrators: 1, fleets: [fleetId], default_fleet: fleetId,
    active_devices: 1, device_limit: administrator ? 1 : 2, allowance: 0, used: 0, period: 0, charge_type: [],
  }).toBytes() } };
  if (request.objectId === fleetId) return { object: { type: customerType("Fleet"), content: customer_FleetBcs.serialize({
    id: fleetId, version: 1, customer_id: customerId, name: "Fixture fleet", budget_id: budgetId,
    devices: [], pending_devices: 0, groups: [], deployments: [], policies: { contents: [] }, enrollment_policies: [],
  }).toBytes() } };
  if (budgetReady && request.objectId === budgetId) {
    const limits = { float_cap: 10_000_000, period_ms: 86_400_000, period_allowance: 10_000_000, max_draws_per_period: 4, min_draw_interval_ms: 60_000 };
    return { object: { objectId: budgetId, type: `${m.type_origins["fleet_budget::FleetBudget"]}::fleet_budget::FleetBudget`, content: fleet_budget_FleetBudgetBcs.serialize({
      id: budgetId, version: 2, registry_id: m.shared_objects.registry.id, owner_cap_id: normalizeSuiAddress("0xb1"), balance: { value: 0 }, paused: false,
      default_limits: limits, low_balance_threshold: 0, device_count: 0, total_deposited: 0, total_withdrawn: 0, total_paid: 0, total_allocated: 0, total_reclaimed: 0,
    }).toBytes() } };
  }
  return responses.getObject(request);
};
client.waitForTransaction = (async () => ({ $kind: "Transaction", Transaction: { digest, status: { success: true } } }));

window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: ({ register }) => register(wallet) }));
Object.assign(window, { acceptance: {
  setFleetAdministrator: (value) => { administrator = value; return queries.invalidateQueries({ queryKey: ["customer-fleets"] }); },
  staleFleet: (stale) => { if (stale) localStorage.setItem(selectionKey(address), "0xdead"); else localStorage.removeItem(selectionKey(address)); window.dispatchEvent(new Event("storage")); },
  fund: () => { gasBalance = "1000000000"; }, expire: () => { expired = true; }, advanceEpoch: () => { epoch = 2n; }, reject: () => { reject = true; }, effectsFail: () => { reject = false; failEffects = true; },
  budgetRace: () => { budgetRace = true; },
  budgetReady: () => { budgetReady = true; return queries.invalidateQueries({ queryKey: ["fleet-budgets"] }); },
  reset: () => { budgetRace = false; reject = false; failEffects = false; chain = m.chain_identifier; expired = false; epoch = 1n; balanceFail = false; inventoryFail = false; },
  hold: () => { let release; const promise = new Promise((resolve) => { release = resolve; }); hold = { promise, release }; },
  release: () => { hold?.release(); hold = null; },
  registerAs: (name, address) => { registerOnSuccess = { id: normalizeSuiAddress("0x" + "3".repeat(64)), name, address: normalizeSuiAddress(address) }; },
  lag: () => { lagging = true; }, index: () => { lagging = false; inventory.push(...unindexed.splice(0)); },
  balanceFail: () => { balanceFail = true; }, inventoryFail: () => { inventoryFail = true; }, wrongChain: () => { chain = "deadbeef"; },
  unsupportedChain: () => { account.chains = ["sui:mainnet"]; listeners.forEach((fn) => fn({ accounts: [account] })); },
  wallets: () => kit.stores.$wallets.get().map((w) => w.name), signCalls: () => signCalls, disconnect: () => kit.disconnectWallet(),
} });
function App() { return COLD_START ? <FleetSelectionProvider><FleetSwitcher /><FleetScope allowWithoutFleet={onboardingRoute("/get-started/")}><FirstRun connect={<ConnectButton />} /></FleetScope><FleetScope><p>Restricted fleet content</p></FleetScope></FleetSelectionProvider> : <FirstRun connect={<ConnectButton />} />; }
createRoot(document.getElementById("root")).render(<QueryClientProvider client={queries}><DAppKitProvider dAppKit={kit}><App /></DAppKitProvider></QueryClientProvider>);
