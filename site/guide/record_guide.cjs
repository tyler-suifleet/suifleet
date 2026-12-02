// Guide screencast recorder (SF-175), run by site/guide/record_guide.py.
//
// Serves the real console static export (dapp/out, built for the verified
// Testnet manifest) on loopback and drives it in headless Chromium through
// the steps in site/guide/steps.json, capturing each step as screencast frames
// that site/guide/encode_guide.py turns into WebM.
//
// The wallet is a scripted Wallet Standard wallet ("SuiFleet Guide Wallet")
// standing in for Slush or an extension. Its throwaway key stays in this Node
// process: the page asks Node to sign through an exposed binding and never
// sees the key, so no secret can appear on screen.
//
// Env: GUIDE_MANIFEST_FILE, GUIDE_SEED_FILE (0600 hex seed), GUIDE_EXPORT,
// GUIDE_OUT (private frames/evidence dir), GUIDE_PHASE (sign-in | rest | rollout),
// GUIDE_STATE (browser storage carried between phases), GUIDE_DEVICES
// (JSON list of device addresses to register), GUIDE_EXTRA (rollout inputs
// read from chain), CHROME_EXECUTABLE.
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), http = require("node:http");
const { performance } = require("node:perf_hooks");
const { appRequire } = require("../../scripts/frontend_test_utils.cjs");
const { chromium } = appRequire("playwright");
const { helpers, reconnect, assertMutationLease } = require("./browser_helpers.cjs");
const { SuiGrpcClient } = appRequire("@mysten/sui/grpc");
const { Ed25519Keypair } = appRequire("@mysten/sui/keypairs/ed25519");
const { Transaction } = appRequire("@mysten/sui/transactions");
const { fromHex, toBase64, fromBase58, toHex } = appRequire("@mysten/sui/utils");

const env = (name) => { const v = process.env[name]; if (!v) throw new Error(`${name} is required`); return v; };
const manifest = JSON.parse(fs.readFileSync(env("GUIDE_MANIFEST_FILE"), "utf8"));
const keypair = Ed25519Keypair.fromSecretKey(fromHex(fs.readFileSync(env("GUIDE_SEED_FILE"), "utf8").trim()));
const address = keypair.getPublicKey().toSuiAddress();
if (manifest.network !== "testnet" || manifest.chain_identifier !== "4c78adac") throw new Error("only verified testnet manifests are allowed");
const chain = "sui:testnet";
const persist = () => {
  const temporary = evidencePath + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(evidence, null, 2), { mode: 0o600 });
  const fd = fs.openSync(temporary, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, evidencePath);
};
function assertLease() { assertMutationLease(env("SUIFLEET_TESTNET_LOCK_TOKEN")); }

const client = new SuiGrpcClient({ network: manifest.network, baseUrl: manifest.rpc_url });
const out = env("GUIDE_OUT"), exportDir = path.resolve(env("GUIDE_EXPORT")), phase = env("GUIDE_PHASE");
const evidencePath = path.join(out, `evidence-${phase}.json`);
const evidence = { phase, console_commit: process.env.GUIDE_CONSOLE_COMMIT, wallet_address: address, transactions: [], steps: [] };
const VIEWPORT = { width: 1280, height: 800 };
let currentStep = null;
const VERSION = process.env.GUIDE_VERSION || "1.0.0";
const DEVICE_NAME = process.env.GUIDE_DEVICE_NAME || "guide-linux-001";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".wasm": "application/wasm", ".woff2": "font/woff2" };

function serve() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let file = path.join(exportDir, decodeURIComponent(url.pathname));
    if (file !== exportDir && !file.startsWith(exportDir + path.sep)) { res.statusCode = 403; return res.end(); }
    try {
      if ((await fsp.stat(file)).isDirectory()) file = path.join(file, "index.html");
    } catch { file = path.join(exportDir, "404.html"); res.statusCode = 404; }
    try {
      res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
      res.end(await fsp.readFile(file));
    } catch { res.statusCode = 404; res.end(); }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// Runs in the page before any console code. Registers the wallet; every
// signature is requested from Node through window.__guideWallet.
const walletScript = ({ address, publicKey, chain }) => {
  const account = { address, publicKey: new Uint8Array(publicKey), chains: [chain], label: "Guide test account",
    features: ["sui:signTransaction", "sui:signAndExecuteTransaction", "sui:signPersonalMessage"] };
  const listeners = new Set();
  const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1d4ed8"/><path d="M8 20.5 16 7l8 13.5-8 4.5z" fill="#fff"/></svg>');
  const wallet = {
    version: "1.0.0", name: "SuiFleet Guide Wallet", icon, chains: [chain], get accounts() { return [account]; },
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => listeners.forEach((fn) => fn({ accounts: [] })) },
      "standard:events": { version: "1.0.0", on: (_event, fn) => { listeners.add(fn); return () => listeners.delete(fn); } },
      "sui:signTransaction": { version: "2.0.0", signTransaction: async ({ transaction, chain: c }) =>
        window.__guideWallet("sign", { tx: await transaction.toJSON(), chain: c }) },
      "sui:signAndExecuteTransaction": { version: "2.0.0", signAndExecuteTransaction: async ({ transaction, chain: c }) =>
        window.__guideWallet("execute", { tx: await transaction.toJSON(), chain: c }) },
      "sui:signPersonalMessage": { version: "1.1.0", signPersonalMessage: async ({ message }) =>
        window.__guideWallet("personal", { message: Array.from(message) }) },
    },
  };
  window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: ({ register }) => register(wallet) }));
};

// Draw the pointer into the page so CDP frames include it.
const { overlayScript } = require("./recording_overlay.cjs");

async function walletBinding(_source, op, payload) {
  assertLease();
  if (payload.chain !== chain || op !== "execute") throw new Error("only testnet execution is supported by this recording wallet");
  const actual = toHex(fromBase58((await client.getChainIdentifier()).chainIdentifier).slice(0, 4));
  if (actual !== "4c78adac") throw new Error("network changed before signing");
  const transaction = Transaction.from(payload.tx);
  const data = transaction.getData();
  if (data.sender && data.sender !== address) throw new Error("unexpected transaction sender");
  if (data.gasData.owner && data.gasData.owner !== address) throw new Error("sponsored signing is not allowed");
  transaction.setSender(address);
  let coins = await client.listCoins({ owner: address }), available = 0n;
  for (;;) {
    for (const coin of coins.objects) available += BigInt(coin.balance);
    if (!coins.hasNextPage) break;
    if (!coins.cursor) throw new Error("gas pagination has no cursor");
    coins = await client.listCoins({ owner: address, cursor: coins.cursor });
  }
  const planned = currentStep === "deploy-group" || currentStep === "staged-rollout" ? 100_000_000 : 40_000_000;
  const gas = Math.min(planned, Number(available - 1_000_000n));
  if (gas < 2_000_000) throw new Error("demo account cannot reserve minimum gas");
  transaction.setGasBudget(gas);
  const bytes = await transaction.build({ client });
  const digest = await Transaction.from(bytes).getDigest();
  // Durable before signing/submission. An unknown outcome stops this run and
  // remains reconcilable by digest; no automatic replay with new bytes.
  const entry = { step: currentStep, digest, status: "unknown", success: false };
  evidence.transactions.push(entry); persist();
  assertLease();
  const signed = await keypair.signTransaction(bytes);
  const result = await client.executeTransaction({ transaction: bytes, signatures: [signed.signature], include: { effects: true } });
  const tx = result.Transaction ?? result.FailedTransaction;
  if (!tx || tx.digest !== digest) throw new Error("execution digest mismatch");
  entry.success = !!result.Transaction && tx.status.success;
  entry.status = entry.success ? "success" : "failure";
  persist();
  if (!entry.success) throw new Error(`transaction failed: ${digest}`);
  await client.waitForTransaction({ digest });
  return { bytes: toBase64(bytes), signature: signed.signature, digest, effects: toBase64(tx.effects.bcs) };
}

class Recorder {
  constructor(page, cdp) { this.page = page; this.cdp = cdp; this.frames = null; this.dir = null; this.count = 0;
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      this.cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (!this.frames) return;
      const name = `${String(++this.count).padStart(5, "0")}.jpg`;
      fs.writeFileSync(path.join(this.dir, name), Buffer.from(data, "base64"));
      // CDP may deliver an older compositor timestamp after a newer one.
      // Preserve delivered frame order and use monotonic capture arrival time.
      this.frames.push({ file: name, t: (performance.timeOrigin + performance.now()) / 1000 + (this.offset || 0), cdp_timestamp: metadata.timestamp });
    });
  }
  async start(step) {
    this.dir = path.join(out, "frames", step);
    const append = process.env.GUIDE_APPEND_STEP === step && fs.existsSync(this.dir);
    let previous = [];
    if (append) {
      const journal = path.join(this.dir, "frames.json");
      previous = fs.existsSync(journal) ? JSON.parse(fs.readFileSync(journal, "utf8")) :
        fs.readdirSync(this.dir).filter(f => /^[0-9]{5}\.jpg$/.test(f)).sort().map(file => ({ file, t: fs.statSync(path.join(this.dir, file)).mtimeMs / 1000 }));
      evidence.steps.push({ step, appended_frames: previous.length, recovered_timing_from_mtimes: !fs.existsSync(journal) });
    } else {
      fs.rmSync(this.dir, { recursive: true, force: true });
    }
    fs.mkdirSync(this.dir, { recursive: true });
    this.offset = previous.length ? previous.at(-1).t + 0.1 - (performance.timeOrigin + performance.now()) / 1000 : 0;
    this.cues = append && fs.existsSync(path.join(this.dir,"cues.json")) ? JSON.parse(fs.readFileSync(path.join(this.dir,"cues.json"))) : [];
    this.frames = previous; this.count = previous.length;
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });
  }
  async stop() {
    await this.page.waitForTimeout(1500);
    await this.cdp.send("Page.stopScreencast");
    const frames = this.frames; this.frames = null;
    fs.writeFileSync(path.join(this.dir, "frames.json"), JSON.stringify(frames));
    fs.writeFileSync(path.join(this.dir, "cues.json"), JSON.stringify(this.cues));
    await this.page.screenshot({ path: path.join(this.dir, "poster.png") });
    return frames.length;
  }
}

// Wait until the wallet has executed `count` more transactions in this step.
async function transactions(page, before, count, timeout = 120000) {
  const start = Date.now();
  while (evidence.transactions.length < before + count || evidence.transactions.slice(before).some(t => t.status === "unknown")) {
    if (evidence.ui_failure?.step === currentStep) throw new Error(`console refused ${currentStep}: ${evidence.ui_failure.reason}`);
    if (Date.now() - start > timeout) throw new Error(`${currentStep}: expected ${count} transaction(s), saw ${evidence.transactions.length - before}`);
    await page.waitForTimeout(500);
  }
  const failed = evidence.transactions.slice(before).filter((t) => !t.success);
  if (failed.length) throw new Error(`${currentStep}: transaction failed on chain: ${failed.map((t) => t.digest).join(", ")}`);
}

const STEPS = {
  async "sign-in"(page, h) {
    await page.goto(`${base}/get-started/`);

    await h.caption("Open the console and choose Get started.");
    await h.pause(1500);
    await h.caption("Click Connect and choose your wallet: Slush, an extension, or Google where enabled.");
    await h.click(page.getByRole("button", { name: "Connect Wallet", exact: true }).first());
    await h.pause(1200);
    await h.caption("This recording uses a scripted test wallet in place of Slush; approve the connection.");
    await h.click(page.getByRole("button", { name: /SuiFleet Guide Wallet/ }).first());

    await h.caption("Connected: the card shows your address and the network (Testnet).");
    await h.pause(2000);
    const before = evidence.transactions.length;
    const create = page.getByRole("button", { name: "Create default fleet", exact: true });
    await page.waitForFunction(() => document.querySelector("#fleet-switcher")?.value || [...document.querySelectorAll("button")].some(b => b.textContent === "Create default fleet" && !b.disabled), null, { timeout: 60000 });
    if (await create.isVisible()) {
      await h.caption("First time only: create your default fleet, then approve the transaction.");
      await h.click(create);
      await transactions(page, before, 1);
    } else {
      await h.caption("This demo reuses its existing fleet. First-time operators choose Create default fleet.");
    }
    await page.locator("#fleet-switcher").waitFor();
    await page.waitForFunction(() => document.querySelector("#fleet-switcher")?.value, null, { timeout: 60000 });
    await page.getByRole("heading", { name: "Get started with SuiFleet" }).waitFor();
    await h.caption("Your fleet is selected. Next choose a plan on Billing: device funds do not increase your device limit.");
    await h.pause(2500);
  },

  async "capacity-plan"(page, h) {
    await h.caption("Check your plan on Billing before funding devices. A plan provides places for devices; device funds pay operating fees.");
    await h.click(h.sidebar("Billing"));
    await page.getByRole("heading", { name: "Billing", exact: true }).waitFor();
    await h.pause(1500);
    await h.caption("Choose Billing. This demonstration uses test tokens and a disposable test tariff, not commercial pricing.");
    const plan = page.getByRole("radiogroup", { name: "Plan" }).getByRole("radio").filter({ hasText: /Pay with SUI/ }).first();
    await plan.waitFor({ timeout: 60000 });
    await page.waitForFunction(() => [...document.querySelectorAll('[role="radio"]')].some(b => !b.disabled && b.textContent.includes("Pay with SUI")), null, { timeout: 60000 });
    await h.click(plan);
    await h.caption("Review the device limit, token amount and price, then click Pay and approve. It is separate from funds for your devices.");
    let before = evidence.transactions.length;
    await h.click(page.getByRole("button", { name: /^Pay [0-9.,]+ SUI$/ }));
    await transactions(page, before, 1);
    // A first purchase also starts the period; the console asks for that second approval itself.
    const activate = page.getByRole("button", { name: "Activate device slots", exact: true });
    const done = page.getByText("Done. Your device slots are active.", { exact: false });
    if (await done.first().waitFor({ timeout: 120000 }).then(() => true, () => false)) {
      await transactions(page, before, 2);
    } else {
      await h.caption("Activate your device slots. This uses the plan balance, not another wallet payment; approval still costs a network fee.");
      before = evidence.transactions.length; await h.click(activate); await transactions(page, before, 1);
    }
    await page.getByText("Devices on your plan", { exact: true }).waitFor({ timeout: 60000 });
    await h.caption("The organization now has places for 100 devices. Next, add funds for device activity; no software has been installed yet.");
    await h.pause(2500);
  },

  async fund(page, h) {
    await h.caption("Choose Billing in the sidebar, then Funds for your devices.");
    await h.click(h.sidebar("Billing"));
    const funds = page.getByRole("heading", { name: "Funds for your devices", exact: true });
    await funds.waitFor();
    await funds.scrollIntoViewIfNeeded();
    await h.pause(1500);
    await h.caption("Move the planner sliders, or enter an amount to add in SUI. Devices use these funds within your limits. File and log storage has its own Storage funds card.");
    await h.type(page.getByLabel("Amount to add (SUI)"), "0.001");
    const before = evidence.transactions.length;
    await h.caption("Click Add funds and approve the deposit in your wallet. Your first deposit sets up your device funds.");
    await h.click(page.getByRole("button", { name: "Add funds", exact: true }));
    await transactions(page, before, 1);
    await page.getByRole("status").filter({ hasText: /Confirmed/ }).first().waitFor({ timeout: 60000 });
    await h.caption("Confirmed. Device funds now shows the confirmed deposit. Device readiness and health are checked separately.");
    await h.pause(3000);
  },

  async "register-device"(page, h) {
    await h.caption("Choose Devices in the sidebar.");
    await h.click(h.sidebar("Devices"));
    await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
    await h.pause(1200);
    await h.caption("Click Register by address. The address comes from the device: suifleet --derive-address.");
    if (process.env.GUIDE_FRESH_DEVICE !== "1" && await page.getByText(DEVICE_NAME, { exact: true }).first().isVisible()) {
      await h.caption("The reusable demo device is already registered. First-time operators use Register by address.");
      await h.pause(3000);
      return;
    }
    await h.click(page.getByRole("button", { name: "Register by address" }));
    await h.type(page.locator('input[name="name"]'), DEVICE_NAME);
    await h.type(page.locator('input[name="deviceAddress"]'), devices[0], 8);
    await h.click(page.locator('select[name="arch"]'));
    await page.locator('select[name="arch"]').selectOption("x86_64");
    const before = evidence.transactions.length;
    await h.caption("Click Register and approve the transaction.");
    await h.click(page.getByRole("button", { name: "Register", exact: true }));
    await transactions(page, before, 1);
    await page.getByText(DEVICE_NAME).first().waitFor({ timeout: 90000 });
    await h.caption("The device is registered. It reports once its client starts on the hardware.");
    await h.pause(3000);
  },

  async "enroll-batch"(page, h) {
    await h.caption("For a production batch, choose Devices in the sidebar, then Add devices.");
    await h.click(h.sidebar("Devices"));
    await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
    await h.click(page.getByRole("button", { name: "Add devices", exact: true }).first());
    await page.getByRole("heading", { name: "Add devices", exact: true }).waitFor();
    await h.pause(1200);
    let before;
    const policy = process.env.GUIDE_DEMO_POLICY;
    if (policy) {
      const option = page.locator(`#policy option[value="${policy}"]`);
      await option.waitFor({ state: "attached", timeout: 60000 });
      const remaining = Number((await option.textContent()).match(/(\d+) left/)?.[1] || 0);
      if (remaining < 2) throw new Error("demo enrollment policy has fewer than two reservations; reconcile its claims before reuse");
      await h.caption("Reuse the demo enrollment batch. First-time operators set a quota and lifetime, then Create batch.");
      await page.locator("#policy").selectOption(policy);
    } else {
      await h.caption("1. Create an enrollment batch: how many devices may enroll, and for how long.");
      await h.type(page.locator('input[name="quota"]'), "10");
      await h.type(page.locator('input[name="days"]'), "14");
      before = evidence.transactions.length;
      await h.click(page.getByRole("button", { name: "Create batch", exact: true }));
      await transactions(page, before, 1);
    }
    await page.waitForFunction(() => document.querySelector("#policy")?.value, null, { timeout: 60000 });
    await h.caption("2. Add devices: import a CSV of serial numbers and names. Rows are checked as you type.");
    await h.click(page.getByRole("tab", { name: "Import CSV", exact: true }));
    await h.type(page.getByLabel("Roster CSV", { exact: true }), `serial,alias\nSN-${VERSION.slice(-6)}-1001,line-a-${VERSION.slice(-6)}-001\nSN-${VERSION.slice(-6)}-1002,line-a-${VERSION.slice(-6)}-002`, 25);
    await h.click(page.getByText("Advanced", { exact: true }));
    await h.type(page.getByLabel("Enrollment gas per claim"), "0.005");
    await page.getByTestId("reservation-check").waitFor();
    await h.caption("Download the credentials: the only copy of the claim keys, for your factory provisioning media.");
    await h.click(page.getByRole("checkbox", { name: "I understand this download is the only copy of these credentials" }));
    const download = page.waitForEvent("download");
    await h.click(page.getByRole("button", { name: /^Download credentials for 2 devices$/ }));
    const file = await download;
    await file.delete(); // Claim keys never leave this run.
    evidence.steps.push({ step: currentStep, credentials: "downloaded and deleted unread" });
    await h.caption("3. Register and enroll: approve the pending transactions. Each device then enrolls itself at first boot.");
    const run = page.getByRole("button", { name: /^Run \d+ pending transactions?$/ });
    await run.waitFor();
    before = evidence.transactions.length;
    await h.click(run);
    await transactions(page, before, 1, 180000);
    await page.getByRole("button", { name: "Nothing pending" }).waitFor({ timeout: 180000 });
    await page.getByTestId("status-counts").waitFor({ timeout: 60000 });
    await h.caption("Claims are registered and waiting for their devices to enroll with suifleet --enroll.");
    await h.pause(3500);
  },

  async "publish-version"(page, h) {
    await h.caption("Choose Software in the sidebar to publish software.");
    await h.click(h.sidebar("Software"));
    await page.getByRole("heading", { name: "Software library", exact: true }).waitFor();
    await h.pause(1200);
    const setup = page.getByRole("button", { name: "Set up publishing", exact: true });
    const start = page.locator("#publish-heading");
    await h.click(page.getByRole("button", { name: "Publish version", exact: true }).first());
    await setup.or(start).first().waitFor({ timeout: 60000 });
    if (await setup.isVisible()) {
      await h.caption("First time only: set up your publisher catalog and approve the transaction.");
      const before = evidence.transactions.length;
      await h.click(setup);
      await transactions(page, before, 1);
    }
    await start.waitFor({ timeout: 90000 });
    await h.caption("Name the component and give the release a semantic version.");
    await h.type(page.getByLabel("Component name"), "guide-app");
    await h.type(page.getByLabel("Semantic version"), VERSION);
    await h.click(page.getByRole("button", { name: "Continue to platform artifacts" }));
    await h.caption("Choose the platform and attach the artifact for it.");
    await page.getByLabel("Operating system").first().selectOption("linux");
    await page.getByLabel("Architecture").first().selectOption("x86_64");
    await page.getByLabel("Artifact").first().setInputFiles({ name: "guide-app-1.0.0.sh", mimeType: "text/x-shellscript",
      buffer: Buffer.from("#!/bin/sh\n# SuiFleet guide example component 1.0.0\necho 'hello from guide-app 1.0.0'\n") });
    await h.click(page.getByText("Optional installer command", {exact:true}));
    await h.type(page.getByLabel("Install command", {exact:true}), "/bin/sh {artifact}");
    await h.pause(1200);
    await h.caption("Delivery: choose Confidential for proprietary software. This public demo artifact is published unencrypted.");
    await h.click(page.getByText("Public (unencrypted)", { exact: true }));
    await h.click(page.getByLabel(/I confirm this artifact and recipe contain nothing confidential/));
    await h.click(page.getByRole("button", { name: "Review version" }));
    await h.caption("Review, then upload to Walrus and register the version. Approve the transaction.");
    const before = evidence.transactions.length;
    await h.click(page.getByRole("button", { name: "Upload and publish version" }));
    await transactions(page, before, 1, 240000);
    await page.getByRole("heading", { name: "Version published" }).waitFor({ timeout: 120000 });
    await h.caption("Version published. It is now in the library, ready to send from Updates.");
    await h.pause(3500);
  },

  async "deploy-group"(page, h) {
    if (process.env.GUIDE_RESULT_ONLY === '1') {
      await h.caption("After the Linux device client processes the update, open Update history to verify its result. This is a disposable software test, not a physical Raspberry Pi.");
      await h.click(h.sidebar('Updates'));
      const history = page.getByRole("heading", { name: "Update history", exact: true });
      await history.waitFor({timeout:60000}); await history.scrollIntoViewIfNeeded();
      await h.click(page.getByRole("button", { name: "By device", exact: true }));
      await page.getByText(DEVICE_NAME,{exact:true}).first().waitFor({timeout:60000});
      await page.getByText('Updated',{exact:true}).first().waitFor({timeout:90000});
      await h.caption("Updated is a verified device receipt: the client downloaded the software, ran its configured installer and reported success. Sending the update alone did not prove this.");
      await h.pause(4500);return;
    }
    await h.caption("On Devices, open the Device groups tab and create a group.");
    await h.click(h.sidebar("Devices"));
    await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
    await h.click(page.getByRole("button", { name: "Device groups", exact: true }));
    const knownGroup = process.env.GUIDE_DEMO_GROUP;
    const existingGroup = page.getByRole("row").filter({ hasText: knownGroup ? knownGroup.slice(0, 14) : "guide-pilot" });
    if (knownGroup) await existingGroup.waitFor({ timeout: 90000 });
    if (!(await existingGroup.isVisible())) {
      await h.click(page.getByRole("button", { name: /^Create (your first )?group$/ }).first());
      await h.type(page.locator('input[name="name"]'), "guide-pilot");
      const createBefore = evidence.transactions.length;
      await h.click(page.getByRole("button", { name: "Create", exact: true }));
      await transactions(page, createBefore, 1);
    }
    const row = existingGroup;
    let before;
    await row.waitFor({ timeout: 90000 });
    await h.caption("Click Manage and add the device to the group.");
    if (knownGroup) await h.caption("Reuse the demo group. First-time operators create a group, then use Manage to add devices.");
    await h.click(row.getByRole("button", { name: "Manage" }));
    before = evidence.transactions.length;
    const dialog = page.getByRole("heading", { name: "Manage — guide-pilot", exact: true }).locator("../..");
    const member = dialog.getByText(DEVICE_NAME).first();
    await member.waitFor({ timeout: 60000 });
    const add = member.locator("..").getByRole("button", { name: "Add", exact: true });
    if (await add.isVisible()) {
      await h.click(add);
      await transactions(page, before, 1);
    }
    await h.pause(2000);
    await h.click(dialog.getByRole("button", { name: "×", exact: true }));
    await h.caption("In Software, choose Deploy this version. It opens New update on Updates.");
    await h.click(h.sidebar("Software"));
    await h.click(page.getByRole("heading", { name: `Version ${VERSION}`, exact: true }).locator("..").getByRole("link", { name: "Deploy this version" }));
    await page.getByRole("heading", { name: "New update", exact: true }).waitFor();
    await h.caption("Select the group as the target and choose Update all now. Keep these groups on this version keeps group members on this release.");
    await h.click(page.getByRole("checkbox", { name: /^guide-pilot [1-9][0-9]* devices?$/ }));
    await h.click(page.getByRole("radio", { name: /^Update all now/ }));
    before = evidence.transactions.length;
    await h.caption("Click Approve and update, and approve in your wallet. Each device in the group checks its membership and applies it.");
    await h.click(page.getByRole("button", { name: /^Approve and update 1 target$/ }));
    await transactions(page, before, 1, 180000);
    await page.getByText("Update sent", { exact: true }).waitFor({ timeout: 120000 });
    await h.caption("Update sent. Devices report signed results under Update history.");
    await h.click(page.getByRole("button", { name: "See it in Update history" }).or(page.getByRole("link", { name: "See it in Update history" })).first());
    await page.getByRole("heading", { name: "Update history", exact: true }).waitFor();
    await h.pause(3500);
  },

  async "access-policy"(page, h) {
    await h.caption("In Software, open Who can open private releases. A policy controls decryption for confidential releases.");
    await h.click(h.sidebar("Software"));
    const access = page.locator("#access");
    await access.waitFor({ timeout: 60000 });
    if (!(await access.evaluate(el => el.open))) await h.click(access.locator("summary").first());
    await page.getByRole("heading", { name: "Who can open private releases", exact: true }).waitFor({ timeout: 60000 });
    let before;
    const knownPolicy = process.env.GUIDE_ACCESS_POLICY;
    const regions = page.getByRole("region", { name: "Policy guide-release", exact: true });
    const existingPolicy = knownPolicy ? regions.filter({ hasText: knownPolicy }) : regions;
    if (knownPolicy) await existingPolicy.waitFor({ timeout: 90000 });
    if (!(await existingPolicy.isVisible())) {
      await h.type(page.getByLabel("Policy name"), "guide-release");
      const createBefore = evidence.transactions.length;
      await h.click(page.getByRole("button", { name: "Create policy", exact: true }));
      await transactions(page, createBefore, 1);
    }
    const policy = existingPolicy;
    await policy.waitFor({ timeout: 90000 });
    await h.caption("Choose Group (you administer) and select guide-pilot. Membership determines which devices may request keys.");
    await policy.getByLabel("Recipient type").selectOption("group");
    const group = policy.getByLabel("Group", { exact: true });
    const recipient = process.env.GUIDE_DEMO_GROUP || await group.locator("option").filter({ hasText: "guide-pilot" }).getAttribute("value");
    if (!recipient) throw new Error("demo group not found in decryption recipients");
    await group.selectOption(recipient);
    before = evidence.transactions.length;
    const grant = policy.getByRole("button", { name: "Grant decryption", exact: true });
    if (await grant.isEnabled()) {
      await h.click(grant);
      await transactions(page, before, 1);
    }
    await policy.getByRole("button", { name: /Revoke group/ }).waitFor({ timeout: 90000 });
    await h.caption("The grant is recorded. Revocation stops future requests; it cannot recall bytes already decrypted.");
    await h.pause(3000);
  },

  async "fleet-settings"(page, h) {
    await h.caption("Open Settings, then Device reporting, to choose reporting and update intervals.");
    await h.click(h.sidebar("Settings"));
    await page.getByRole("heading", { name: "Device reporting", exact: true }).waitFor();
    await page.locator('input[name="checkIntervalMs"]:not(:disabled)').first().check();
    await h.caption("Review the estimate, then save. Saving settings does not add funds.");
    const before = evidence.transactions.length;
    await h.click(page.getByRole("button", { name: "Save settings", exact: true }));
    await h.pause(500);
    const confirm = page.getByRole("button", { name: "Save anyway", exact: true });
    if (await confirm.isVisible()) {
      await h.caption("This small demo fleet's funds do not cover the estimate. Save anyway records settings only; it adds no funds.");
      await h.click(confirm);
    }
    await transactions(page, before, 1);
    await page.getByRole("status").filter({ hasText: "Settings saved. Devices apply them at their next check." }).waitFor({ timeout: 90000 });
    await h.caption("Devices apply settings at their next check. Billing, under Funds for your devices, holds their funds separately.");
    await h.click(page.getByRole("link", { name: /^Device funds on Billing/ }));
    await page.getByRole("heading", { name: "Funds for your devices", exact: true }).waitFor();
    await h.pause(3000);
  },

  async "staged-rollout"(page, h, extra) {
    await h.caption("Choose Updates in the sidebar, then New update, to release in stages.");
    await h.click(h.sidebar("Updates"));
    await page.getByRole("heading", { name: "Updates", exact: true }).waitFor();
    await h.pause(1500);
    let before;
    if (!extra.rollout) {
    const start = page.getByRole("button", { name: "New update", exact: true });
    if (await start.isVisible()) await h.click(start);
    await page.getByRole("heading", { name: "New update", exact: true }).waitFor();
    await h.caption("Choose the published version and devices, then under How to roll out choose Roll out gradually.");
    const library = page.getByLabel("Software version");
    const recipe = library.locator("option").filter({ hasText: `guide-app ${VERSION}` });
    await recipe.waitFor({ state: "attached", timeout: 90000 });
    await library.selectOption(await recipe.getAttribute("value"));
    await h.click(page.getByRole("checkbox", { name: new RegExp(DEVICE_NAME) }));
    await h.click(page.getByRole("radio", { name: /^Roll out gradually/ }));
    await h.caption("Set the number of batches. Each device belongs to only one batch.");
    await h.type(page.getByLabel("Number of batches"), "1");
    await h.caption("Set the wait between batches and the failure limit, then review the exact plan. Creating a rollout does not start any device.");
    before = evidence.transactions.length;
    await h.click(page.getByRole("button", { name: "Approve and create rollout", exact: true }));
    await transactions(page, before, 1);
    await page.getByText("Rollout created", { exact: true }).waitFor({ timeout: 90000 });
    } else {
      await h.caption("Progress is saved on chain. Return to the recorded rollout to continue without recreating it.");
      await page.goto(`${base}/updates/?rollout=${extra.rollout}`);
    }
    const overview = page.getByTestId("rollout-overview");
    await overview.waitFor({ timeout: 90000 });
    const card = overview.getByRole("article").filter({ hasText: `guide-app ${VERSION}` }).first();
    await card.getByText("Running", { exact: true }).waitFor({ timeout: 90000 });
    await h.caption("Under Active rollouts, choose Start next batch to admit the first devices after checking device health.");
    await h.click(card.getByRole("button", { name: "Start next batch", exact: true }));
    const panel = page.locator("#rollout-panel");
    await panel.waitFor({ timeout: 60000 });
    await h.pause(1500);
    await h.caption("This plan is created with devices waiting, not installed. Only admit devices after reporting is configured and current signed health is available.");
    await h.caption("Pause stops new devices from starting; it does not undo an update already allowed to start. This example deliberately admits no devices.");
    await h.type(panel.getByLabel("Audit reason"), "Guide demonstration: wait for configured device reporting");
    before = evidence.transactions.length;
    await h.click(panel.getByRole("button", { name: "Pause", exact: true }));
    await transactions(page, before, 1);
    await card.getByText("Paused", { exact: true }).waitFor({ timeout: 90000 });
    await h.caption("The saved plan is paused. Return after reporting is ready to resume and explicitly approve the next batch. This clip does not demonstrate a healthy rollout or automatic advancement.");
    await h.pause(4000);
  },
};

let base;
const devices = JSON.parse(process.env.GUIDE_DEVICES || "[]");
(async () => {
  const server = await serve();
  base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true, args: ["--no-sandbox"] });
  const statePath = env("GUIDE_STATE");
  const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true,
    storageState: phase !== "sign-in" && fs.existsSync(statePath) ? statePath : undefined });
  await context.exposeBinding("__guideWallet", walletBinding);
  await context.addInitScript(walletScript, { address, publicKey: Array.from(keypair.getPublicKey().toSuiBytes()), chain });
  await context.addInitScript(overlayScript);
  // Record every host the console contacts besides loopback, the manifest's
  // fullnodes and Walrus endpoints, so the evidence shows what a viewer's
  // browser would reach.
  const expected = new Set(["127.0.0.1", ...(manifest.rpc_urls || [manifest.rpc_url]).map((u) => new URL(u).hostname),
    ...Object.values(manifest.walrus || {}).filter(Boolean).map((u) => new URL(u).hostname)]);
  const other = new Set();
  await context.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    if (!expected.has(host)) other.add(host);
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("dialog", async (dialog) => {
    evidence.ui_failure = { step: currentStep, reason: dialog.message() };
    evidence.steps.push({ step: currentStep, dialog: dialog.message() }); persist();
    console.log(`dialog in ${currentStep}: ${dialog.message()}`);
    await dialog.dismiss();
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const recorder = new Recorder(page, await context.newCDPSession(page));
  const h = helpers(page), originalCaption = h.caption;
  h.caption = async text => {
    if (text && recorder.frames) recorder.cues.push({ text, t:(performance.timeOrigin + performance.now())/1000 + (recorder.offset||0) });
    await originalCaption(text);
  };
  const extra = process.env.GUIDE_EXTRA ? JSON.parse(process.env.GUIDE_EXTRA) : {};
  const PHASES = { "sign-in": "sign-in", rest: "capacity-plan,fund,register-device,enroll-batch,publish-version,deploy-group,access-policy,fleet-settings", rollout: "staged-rollout", inspect: "" };
  const names = (process.env.GUIDE_STEPS || PHASES[phase]).split(",").filter(Boolean);
  let failure;
  try {
    if (phase !== "sign-in") {
      console.log(`bootstrap ${phase}: open console`);
      await page.goto(`${base}/`);
      await reconnect(page);
    }
    for (const name of names) {
      currentStep = name;
      console.log(`recording ${name}`);
      await recorder.start(name);
      await STEPS[name](page, h, extra);
      await h.caption("");
      const frames = await recorder.stop();
      evidence.steps.push({ step: name, frames }); persist();
    }
    await context.storageState({ path: statePath });
  } catch (error) {
    failure = error;
    await page.screenshot({ path: path.join(out, `failure-${currentStep}.png`) }).catch(() => {});
    console.error(`step ${currentStep} failed: ${error.stack || error}`);
  } finally {
    evidence.page_errors = errors;
    evidence.other_hosts = [...other].sort();
    persist();
    await context.storageState({ path: statePath });
    await browser.close();
    server.close();
  }
  // The SDK gRPC HTTP/2 channel may keep Node alive after browser shutdown.
  process.exit(failure ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
