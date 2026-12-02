// Shared chain proofs: concurrent callers share one read, results expire, failures are never kept.
const assert = require('node:assert/strict');
const { loader } = require('./frontend_test_utils.cjs');
const { cachedRead, PROOF_REUSE_MS, shareReads } = loader()('lib/read-cache.ts');
(async () => {
  let t = 0, reads = 0; const now = () => t, owner = {};
  const read = () => cachedRead(owner, 'k', PROOF_REUSE_MS, async () => ++reads, now);
  assert.deepEqual(await Promise.all([read(), read(), read()]), [1, 1, 1], 'concurrent callers share one read');
  t += PROOF_REUSE_MS - 1; assert.equal(await read(), 1, 'reused inside the window');
  t += 1; assert.equal(await read(), 2, 're-read once the window passes');
  assert.equal(await cachedRead({}, 'k', PROOF_REUSE_MS, async () => 'other', now), 'other', 'separate clients never share');
  let fail = true;
  const flaky = () => cachedRead(owner, 'f', PROOF_REUSE_MS, async () => { if (fail) throw Error('chain identifier mismatch'); return 'ok'; }, now);
  await assert.rejects(flaky(), /mismatch/); fail = false;
  assert.equal(await flaky(), 'ok', 'a failed proof is not kept');
  assert.equal(shareReads(), false, 'scripts and tests always read fresh');
  console.log('PASS: read cache shares concurrent proofs, expires after the window, keeps no failures, and is browser-only');
})().catch(e => { console.error(e); process.exit(1); });
