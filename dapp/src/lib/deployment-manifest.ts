import clientPackage from "../../package.json";
import type { SuiGrpcClient } from "@mysten/sui/grpc";
import { bcs } from "@mysten/sui/bcs";
import { fromBase58, toHex, normalizeStructTag } from "@mysten/sui/utils";
import { UpgradeCapBcs } from "./move-bcs";
import { cachedRead, PROOF_REUSE_MS, shareReads } from "./read-cache";

import { REQUIRED_TYPES, PROTOCOL_VERSION, MANIFEST_SCHEMA_VERSION } from "./protocol-version";
export { REQUIRED_TYPES } from "./protocol-version";
import { PASSKEY_TYPES, SUBSCRIPTION_TYPES, APPROVAL_TYPES, AUDIT_TYPES, GROUP_BATCH_TYPES, SECURITY_DELAY_TYPES, SECURITY_TYPES, BUDGET_TYPES, CATALOG_TYPES, HANDOVER_TYPES, SEAL_POLICY_TYPES, ROLLOUT_HEALTH_TYPES, SETTINGS_TYPES, INBOX_TYPES, CUSTOMER_TYPES, SHARD_TYPES, RECURRING_WINDOW_TYPES } from "./protocol-version";
export { PASSKEY_TYPES, APPROVAL_TYPES, SECURITY_DELAY_TYPES, SECURITY_TYPES, BUDGET_TYPES, CATALOG_TYPES, SEAL_POLICY_TYPES, ROLLOUT_HEALTH_TYPES, SETTINGS_TYPES, INBOX_TYPES, CUSTOMER_TYPES, SHARD_TYPES, RECURRING_WINDOW_TYPES } from "./protocol-version";
function manifestTypes(m: DeploymentManifest): string[] {
  const types: string[] = [...REQUIRED_TYPES];
  for (const [label, group] of [["passkey factor", PASSKEY_TYPES], ["subscription", SUBSCRIPTION_TYPES], ["second person", APPROVAL_TYPES], ["security delay", SECURITY_DELAY_TYPES], ["security policy", SECURITY_TYPES], ["rollout audit", AUDIT_TYPES], ["catalog", CATALOG_TYPES], ["seal policy", SEAL_POLICY_TYPES], ["fleet budget", BUDGET_TYPES], ["fleet settings", SETTINGS_TYPES], ["rollout health", ROLLOUT_HEALTH_TYPES], ["fleet inbox", INBOX_TYPES], ["customer", CUSTOMER_TYPES], ["receipt shards", SHARD_TYPES], ["recurring window", RECURRING_WINDOW_TYPES]] as const) {
    const present = group.filter(name => name in m.type_origins);
    if (present.length && present.length !== group.length) fail(`partial ${label} type origins`);
    types.push(...present);
  }
  return [...types, ...[...HANDOVER_TYPES, ...GROUP_BATCH_TYPES].filter(name => name in m.type_origins)];
}
export interface DeploymentManifest {
  // Optional for legacy nonpayment deployments; payments require a pinned payee.
  treasury_payee?: string;
  subscription_coins?: { USDC: { coin_type: string; decimals: number }; SUI?: { coin_type: string; decimals: number } };
  schema_version: number;
  protocol_version: number;
  network: "localnet" | "devnet" | "testnet" | "mainnet";
  chain_identifier: string;
  rpc_url: string;
  call_package_id: string;
  upgrade_cap_id: string;
  package_version: string;
  type_origins: Record<string, string>;
  shared_objects: { registry: { id: string; initial_shared_version: string } };
  supported_clients: Record<string, { min: string; max_exclusive: string }>;
  walrus: { publisher_url: string; aggregator_url: string; publisher_urls?: string[]; aggregator_urls?: string[] };
}
function fail(message: string): never { throw new Error(`Deployment manifest: ${message}`); }
export function normalizeId(value: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) fail("invalid Sui ID");
  return `0x${value.slice(2).toLowerCase().padStart(64, "0")}`;
}
function version(value: string): number[] {
  if (typeof value !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(value)) fail("invalid client version");
  return value.split(".").map(Number);
}
function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; }
  return 0;
}
function endpoint(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) fail("invalid public endpoint");
}
function validateTreasuryPayee(value: unknown): string {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/.test(value) || BigInt(value) === BigInt(0))
    fail("treasury payee mismatch: missing or malformed pinned address; payment blocked");
  return value;
}
// Payment and card-checkout callers must use this guard before signing/redirecting.
// A SuiNS lookup, wallet account or provider response never supplies the payee.
export function treasuryPayee(expectedPayee?: string): string {
  const payee = validateTreasuryPayee(requireManifest().treasury_payee);
  if (expectedPayee !== undefined && expectedPayee !== payee)
    fail("treasury payee mismatch: payment recipient differs from manifest; payment blocked");
  return payee;
}
function validateSubscriptionCoins(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("invalid subscription coins");
  const coins = value as Record<string, { coin_type?: unknown; decimals?: unknown }>;
  if (!("USDC" in coins) || Object.keys(coins).some(key => !["USDC", "SUI"].includes(key))) fail("subscription coins require USDC and optionally SUI");
  for (const [symbol, coin] of Object.entries(coins)) {
    if (!coin || typeof coin !== "object" || Object.keys(coin).sort().join(",") !== "coin_type,decimals" ||
      typeof coin.coin_type !== "string" || !/^0x[0-9a-f]{64}::[a-zA-Z_][a-zA-Z_0-9]*::[a-zA-Z_][a-zA-Z_0-9]*$/.test(coin.coin_type) ||
      BigInt(coin.coin_type.split("::")[0]) === BigInt(0) || coin.decimals !== (symbol === "USDC" ? 6 : 9)) fail("invalid subscription coin descriptor");
    if (symbol === "SUI" && coin.coin_type !== "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI") fail("invalid SUI subscription coin type");
  }
}
export function subscriptionCoin(symbol: "USDC" | "SUI", expectedType: string, expectedPayee: string): string {
  const manifest = requireManifest();
  treasuryPayee(expectedPayee);
  validateSubscriptionCoins(manifest.subscription_coins);
  const coin = manifest.subscription_coins?.[symbol];
  if (!coin || coin.coin_type !== expectedType) fail("subscription coin mismatch; payment blocked");
  return coin.coin_type;
}
export function parseManifest(raw: string): DeploymentManifest {
  const m: DeploymentManifest = JSON.parse(raw);
  if (m.schema_version !== MANIFEST_SCHEMA_VERSION || m.protocol_version !== PROTOCOL_VERSION) fail("unsupported schema/protocol");
  if (!["localnet", "devnet", "testnet", "mainnet"].includes(m.network)) fail("unsupported network");
  if ((m.network === "mainnet" && m.chain_identifier !== "35834a8a") || (m.network === "testnet" && m.chain_identifier !== "4c78adac")) fail("network label/chain mismatch");
  if (!/^[0-9a-f]{8}$/.test(m.chain_identifier)) fail("invalid chain identifier");
  if (typeof m.package_version !== "string" || !/^[1-9][0-9]*$/.test(m.package_version)) fail("invalid package version");
  if ("treasury_payee" in m) validateTreasuryPayee(m.treasury_payee);
  if ("subscription_coins" in m) {
    validateSubscriptionCoins(m.subscription_coins); validateTreasuryPayee(m.treasury_payee);
    const usdc = { testnet: "0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC", mainnet: "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC" };
    if ((m.network === "testnet" || m.network === "mainnet") && m.subscription_coins?.USDC.coin_type !== usdc[m.network]) fail("subscription USDC differs from Circle type origin");
  }
  normalizeId(m.call_package_id);
  normalizeId(m.upgrade_cap_id);
  normalizeId(m.shared_objects.registry.id);
  if (typeof m.shared_objects.registry.initial_shared_version !== "string" || !/^[1-9][0-9]*$/.test(m.shared_objects.registry.initial_shared_version)) fail("invalid shared version");
  for (const name of manifestTypes(m)) normalizeId(m.type_origins[name]);
  const range = m.supported_clients.dapp;
  const current = version(clientPackage.version);
  if (compare(version(range.min), current) > 0 || compare(current, version(range.max_exclusive)) >= 0) fail("unsupported dapp client version");
  endpoint(m.rpc_url); endpoint(m.walrus.publisher_url); endpoint(m.walrus.aggregator_url);
  for (const list of [m.walrus.publisher_urls, m.walrus.aggregator_urls]) {
    if (list !== undefined) {
      if (!Array.isArray(list) || !list.length) fail("endpoint list must be nonempty");
      for (const url of list) endpoint(url);
    }
  }
  return m;
}
// Absence permits an unconfigured static build, but never a query or transaction.
export const MANIFEST = process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST
  ? parseManifest(process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST) : undefined;
export function requireManifest(): DeploymentManifest {
  return MANIFEST ?? fail("not configured; generate frontend.env from a verified manifest");
}
export function moveType(name: typeof PASSKEY_TYPES[number] | typeof SUBSCRIPTION_TYPES[number] | typeof APPROVAL_TYPES[number] | typeof SECURITY_DELAY_TYPES[number] | typeof SECURITY_TYPES[number] | typeof AUDIT_TYPES[number] | typeof GROUP_BATCH_TYPES[number] | typeof REQUIRED_TYPES[number] | typeof CATALOG_TYPES[number] | typeof SEAL_POLICY_TYPES[number] | typeof HANDOVER_TYPES[number] | typeof BUDGET_TYPES[number] | typeof SETTINGS_TYPES[number] | typeof ROLLOUT_HEALTH_TYPES[number] | typeof INBOX_TYPES[number] | typeof CUSTOMER_TYPES[number] | typeof SHARD_TYPES[number] | typeof RECURRING_WINDOW_TYPES[number]): string {
  const m = requireManifest();
  return `${normalizeId(m.type_origins[name])}::${name}`;
}
// Recheck before each operation: always fresh, so a network reset is caught before anything is signed.
export async function verifyDeployment(client: SuiGrpcClient, m = requireManifest()): Promise<void> {
  return verifyDeploymentNow(client, m);
}

/** For read-only screens: in a browser tab a successful proof is shared for PROOF_REUSE_MS so one
 * page load does not repeat it dozens of times. Never use before building or signing a transaction. */
export async function verifyDeploymentForReads(client: SuiGrpcClient, m = requireManifest()): Promise<void> {
  if (!shareReads()) return verifyDeploymentNow(client, m);
  return cachedRead(client, `deployment:${m.chain_identifier}:${m.call_package_id}:${m.package_version}:${m.upgrade_cap_id}:${m.shared_objects.registry.id}`, PROOF_REUSE_MS, () => verifyDeploymentNow(client, m));
}

async function verifyDeploymentNow(client: SuiGrpcClient, m: DeploymentManifest): Promise<void> {
  // SDK getChainIdentifier caches service info indefinitely; read it directly.
  const { response } = await client.ledgerService.getServiceInfo({});
  if (!response.chainId) fail("missing chain identifier");
  const digest = fromBase58(response.chainId);
  if (digest.length !== 32 || toHex(digest.slice(0, 4)) !== m.chain_identifier) fail("chain identifier mismatch; network may have reset");
  const registry = m.shared_objects.registry;
  const [{ object: packageObject }, { object: cap }, { object }] = await Promise.all([
    client.getObject({ objectId: m.call_package_id, include: { objectBcs: true } }),
    client.getObject({ objectId: m.upgrade_cap_id, include: { content: true } }),
    client.getObject({ objectId: registry.id }),
  ]);
  const raw = bcs.Object.parse(packageObject.objectBcs).data;
  if (!raw.Package || raw.Package.version !== m.package_version || normalizeId(raw.Package.id) !== normalizeId(m.call_package_id)) fail("package metadata mismatch");
  for (const name of manifestTypes(m)) {
    const [module, datatype] = name.split("::");
    const entries = raw.Package.typeOriginTable.filter((entry) => entry.moduleName === module && entry.datatypeName === datatype);
    if (entries.length !== 1 || normalizeId(entries[0].package) !== normalizeId(m.type_origins[name])) fail(`type origin mismatch: ${name}`);
  }
  if (normalizeStructTag(cap.type) !== normalizeStructTag("0x2::package::UpgradeCap")) fail("invalid UpgradeCap type");
  const capFields = UpgradeCapBcs.parse(cap.content);
  if (normalizeId(capFields.package) !== normalizeId(m.call_package_id) || capFields.version !== m.package_version) fail("UpgradeCap does not identify latest call package/version");
  const expected = `${normalizeId(m.type_origins["device_registry::DeviceRegistry"])}::device_registry::DeviceRegistry`;
  if (normalizeStructTag(object.type) !== expected || object.owner.$kind !== "Shared" || object.owner.Shared.initialSharedVersion !== registry.initial_shared_version) fail("registry type/shared version mismatch");
}
