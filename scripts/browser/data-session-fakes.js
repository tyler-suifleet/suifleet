import { useEffect, useState } from "react";
// Test-only dependencies for the real Fleet archives page (scripts/test_data_session_browser.cjs).
// Chain reads, Seal and Walrus are controlled so a read can be held open while
// the signed Seal session expires; window.__control drives it from Playwright.
const operator = "0x000000000000000000000000000000000000000000000000000000000000000a";
const device = "0x00000000000000000000000000000000000000000000000000000000000000d1";
const control = { keys: [], reads: [], fleet: "fleet-a" };
window.__control = control;

const account = { address: operator, chains: ["sui:localnet"] };
const client = { $extend: () => ({ walrus: { systemState: async () => ({committee:{epoch:5}}), stakingState: async () => ({ epoch_duration: "86400000", epoch_state: { $kind: "EpochChangeDone", EpochChangeDone: String(Date.UTC(2026, 11, 3)) } }) } }) };
const wallet = {
  stores: { $connection: { get: () => ({ account }) }, $currentNetwork: { get: () => "localnet" } },
  signPersonalMessage: async () => ({ signature: "signed" }),
};
export const useCurrentAccount = () => account;
export const useCurrentClient = () => client;
export const useDAppKit = () => wallet;

export class SessionKey {
  static async create() { const key = new SessionKey(); control.keys.push(key); return key; }
  constructor() { this.expired = false; }
  getPersonalMessage() { return new Uint8Array(1); }
  async setPersonalMessageSignature() {}
  isExpired() { return this.expired; }
}

export const useDevices = () => ({ data: [] });
export const useFleetTransaction = () => ({ mutateAsync: async () => {}, isPending: false });

export const DATA_CONFIG = { budgetId: "0xb1", typeOrigin: "0x81", packageId: "0x81", fleetId: "0xf1" };
export const useFleetDataConfig = () => DATA_CONFIG;
export const useFleetSelection = () => {
  const [identity, setIdentity] = useState(control.fleet);
  useEffect(() => {
    const changed = () => setIdentity(control.fleet);
    window.addEventListener('fixture-fleet-change', changed);
    return () => window.removeEventListener('fixture-fleet-change', changed);
  }, []);
  return { supported: false, identity };
};
export const fetchManagedBudget = async () => { throw Error("Unexpected managed budget read in support-session fixture"); };
export const readFleetData = async () => ({ support: [operator] });
export const readDeviceData = async () => ({ id: "0xe1", anchor_count: "1" });
export const listFleetDeviceIds = async () => ({ devices: [device], cursor: null, hasNextPage: false });
// Index 1 is an older-period upload whose storage has ended (still listed, not openable).
export const readAnchorEntries = async () => ({ entries: [{ index: 0, anchor: { kind: 0, at_ms: "1", end_epoch: 100 } }, { index: 1, anchor: { kind: 1, at_ms: "2", end_epoch: 3 } }], next: 2 });
export const fetchBudgets = async () => [];
export const archiveDecryptor = async () => () => {};
// Each archive read waits until the test resolves it.
export const fetchVerifiedArchive = () => new Promise((resolve) => control.reads.push(resolve));
export const requireManifest = () => ({ network: "localnet" });
export const verifyDeployment = async () => {};
export const verifyDeploymentForReads = async () => {};
export const SEAL_SETTINGS = {};
export const WALRUS_AGGREGATOR = "";
export const walrus = () => ({});
export const TESTNET_WALRUS_PACKAGE_CONFIG = {};

export const liveArchiveEntries = async (_client,_config,_device,entries) => entries.filter(e => e.anchor.end_epoch > 5);
export const archiveEntryStatus = async (_client,_config,_device,entries,epoch) => entries.map(e => ({ ...e, expired: e.anchor.end_epoch <= epoch, endEpoch: e.anchor.end_epoch }));

export const parseCompactHead = () => { throw Error('This session fixture has no compact history'); };
export const verifyLogFile = () => { throw Error('This session fixture has no device log files'); };

// The policy panel has its own authority/async tests; this fixture isolates sessions.
export const StreamRetentionPanel = () => null;

// Usage metering is covered by test_data_metering.cjs; isolate Seal session lifetime here.
export const DataUsage = () => null;

// Generic browsing has its own real-browser harness; isolate archive sessions here.
export const FleetDataBrowser = () => null;
export const useFleetDataAdapter = () => ({ adapter: { page: async () => ({ rows: [], more: false }) }, owner: false, scope: "fixture", devices: [], configured: true });
