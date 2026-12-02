//! Durable encrypted archive scheduler. The local codec handles public
//! ciphertext and storage-node traffic only; all signatures remain native.
use std::{path::{Path, PathBuf}, str::FromStr, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sui_sdk_types::Address;
use crate::{fleet_data::{Archive, Record, Task}, telemetry};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub storage_package: String,
    pub storage_type_origin: String,
    pub system_id: String,
    pub walrus_package: String,
    pub key_server_package: String,
    pub key_servers: Vec<crate::config::KeyServerConfig>,
    pub threshold: u8,
    /// Explicitly configured local Node executable and reviewed codec file.
    pub node: PathBuf,
    pub codec: PathBuf,
    pub codec_sha256: String,
    /// Requires the reviewed additive CompactHead API on the configured package.
    /// Disabled for existing deployments until they are explicitly upgraded.
    #[serde(default)]
    pub compact_history: bool,
    /// Opt in to multi-item encrypted patches on the existing upload path.
    #[serde(default)]
    pub quilt: bool,
    /// Opt in only after upgrading fleet_data and storage to the stream API.
    #[serde(default)]
    pub stream_retention: bool,
    #[serde(default)] pub opaque: bool,
    #[serde(default)] pub walrus_streams: Vec<String>,
}
impl Config {
    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(!self.opaque || self.quilt, "opaque storage requires Quilt");
        anyhow::ensure!(self.walrus_streams.len() <= 64 && (self.walrus_streams.is_empty() || self.opaque)
            && self.walrus_streams.iter().all(|s|crate::streams::valid_name(s)), "invalid Walrus streams");
        for id in [&self.storage_package, &self.storage_type_origin, &self.system_id, &self.walrus_package, &self.key_server_package] { Address::from_str(id)?; }
        anyhow::ensure!(!self.key_servers.is_empty() && self.key_servers.len() < 255 && self.threshold > 0
            && self.threshold as usize <= self.key_servers.len() && self.key_servers.iter().all(|s| s.weight == 1), "invalid archive encryption providers/threshold (equal weights required)");
        anyhow::ensure!(self.node.is_absolute() && self.codec.is_absolute() && self.codec_sha256.len() == 64
            && hex::decode(&self.codec_sha256)?.len() == 32, "configure absolute codec paths and SHA256");
        let mut ids = std::collections::HashSet::new();
        for server in &self.key_servers {
            anyhow::ensure!(ids.insert(Address::from_str(&server.object_id)?), "duplicate archive key server");
            anyhow::ensure!(server.api_key_name.is_none() && server.api_key_file.is_none(), "public-key archive encryption needs no provider credentials");
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
struct Pending {
    seq: u64, kind: u8, request_seq: u64, fingerprint: String, anchor_index: u64, logs: Vec<u64>,
    blob_id: String, root_hash: String, ciphertext_sha256: Vec<u8>,
    #[serde(default)] registration: Option<String>,
    #[serde(default)] blob_object_id: Option<String>,
    #[serde(default)] certificate: Option<Certificate>,
    #[serde(default)] certification_digest: Option<String>,
    #[serde(default)] anchor_digest: Option<String>,
    /// Fingerprint of the archived shadow snapshot (schema 2), if any.
    #[serde(default)] shadows: String,
    /// None is a legacy journal; Some(empty) starts a compact history.
    #[serde(default)] previous_head: Option<Vec<u8>>,
    #[serde(default)] items: Vec<crate::fleet_data::QuiltItem>,
    #[serde(default)] size: Option<u64>,
    /// Pin the registration API across restart/config changes.
    #[serde(default)] stream_retention: bool,
    #[serde(default)] opaque_items: Vec<crate::opaque::Index>,
    #[serde(default)] opaque_sources: Vec<(u64, String, u64)>,
    #[serde(default)] attempts: u32,
    #[serde(default)] created_ms: u64,
    #[serde(default)] retry_at_ms: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Certificate { pub signature: String, pub bitmap: String, pub message: String }
#[derive(Default, Serialize, Deserialize)]
struct Completed { crash: String, #[serde(default)] request_seq: u64,
    #[serde(default)] opaque: bool,
    #[serde(default)] shadows: String,
    #[serde(default)] seq: u64, #[serde(default)] registration: Option<String>,
    #[serde(default)] certification: Option<String>, #[serde(default)] anchor: Option<String> }
pub(crate) fn atomic(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let temporary = path.with_extension("tmp");
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&temporary)?;
    f.write_all(bytes)?; f.sync_all()?; std::fs::rename(&temporary, path)?;
    std::fs::File::open(path.parent().unwrap())?.sync_all()?; Ok(())
}
fn load<T: for<'a> Deserialize<'a>>(path: &Path) -> anyhow::Result<Option<T>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(serde_json::from_slice(&b).map_err(|_| anyhow::anyhow!("invalid archive journal"))?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None), Err(e) => Err(e.into()),
    }
}
async fn codec(task: &Task, config: &Config, dir: &Path, operation: &str, extra: Value) -> anyhow::Result<Value> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    anyhow::ensure!(hex::encode(Sha256::digest(std::fs::read(&config.codec)?)) == config.codec_sha256.to_ascii_lowercase(), "archive codec checksum mismatch");
    let mut request = json!({ "operation": operation, "chain": task.sui.manifest().chain_identifier,
        "rpc_url": task.sui.manifest().rpc_url, "ciphertext_path": dir.join("ciphertext.bin"),
        "system_id": config.system_id, "walrus_package": config.walrus_package,
        "storage_package": config.storage_package, "storage_type_origin": config.storage_type_origin,
        "storage_id": task.config.storage_id, "device_id": task.device_id });
    if operation != "prepare" {
        if let Some(pending) = load::<Pending>(&dir.join("pending.json"))? {
            if !pending.items.is_empty() { request["items"] = quilt_arguments(dir, &pending.items)["items"].clone(); }
        }
    }
    for (k,v) in extra.as_object().ok_or_else(|| anyhow::anyhow!("invalid codec arguments"))? { request[k] = v.clone(); }
    let mut command = tokio::process::Command::new(&config.node);
    command.arg(&config.codec);
    crate::apply::harden(&mut command, dir, None);
    command.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let mut input = serde_json::to_vec(&request)?; input.push(b'\n');
    // The supervisor kills unregistered children. Keep the helper registered
    // and reap its entire process group on timeout/error, even if our caller
    // is cancelled while storage-node traffic is in flight.
    let result = tokio::spawn(async move {
        let mut child = crate::supervisor::spawn_tracked(&mut command)?;
        let mut reaped = false;
        let result = tokio::time::timeout(Duration::from_secs(300), async {
            child.take_stdin().ok_or_else(|| anyhow::anyhow!("missing codec input"))?.write_all(&input).await?;
            let mut stdout = child.take_stdout().ok_or_else(|| anyhow::anyhow!("missing codec output"))?.take(16_385);
            let mut output = Vec::new(); stdout.read_to_end(&mut output).await?;
            anyhow::ensure!(output.len() <= 16_384, "archive codec response too large");
            let status = child.wait().await?; reaped = true;
            anyhow::ensure!(status.success(), "archive codec unavailable");
            Ok::<_, anyhow::Error>(serde_json::from_slice::<Value>(&output).map_err(|_| anyhow::anyhow!("invalid codec response"))?)
        }).await.unwrap_or_else(|_| Err(anyhow::anyhow!("archive codec timeout")));
        if !reaped { crate::apply::kill_group(child.pid() as i32); let _ = child.wait().await; }
        result
    }).await.map_err(|_| anyhow::anyhow!("archive codec task failed"))??;
    Ok(result)
}
fn string(v: &Value, field: &str) -> anyhow::Result<String> {
    Ok(v[field].as_str().ok_or_else(|| anyhow::anyhow!("invalid codec field {field}"))?.to_owned())
}

// Validate the complete response before changing retry-persisted state. A codec
// error must leave encoding_fresh true so the next attempt can prepare again.
fn accept_encoding(pending: &mut Pending, encoded: &Value) -> anyhow::Result<()> {
    let blob_id = string(encoded, "blob_id")?;
    let root_hash = string(encoded, "root_hash")?;
    let size = encoded["size"].as_u64();
    anyhow::ensure!(pending.items.is_empty() || size.is_some(), "Quilt codec omitted encoded size");
    anyhow::ensure!(size.is_none_or(|n| n > 0 && n <= crate::fleet_data::MAX_ARCHIVE as u64), "invalid encoded archive size");
    anyhow::ensure!(!blob_id.is_empty() && !root_hash.is_empty(), "empty codec encoding identity");
    pending.blob_id = blob_id;
    pending.root_hash = root_hash;
    pending.size = size;
    Ok(())
}

fn quilt_arguments(dir: &Path, items: &[crate::fleet_data::QuiltItem]) -> Value {
    if items.is_empty() { return json!({}); }
    json!({"items": items.iter().map(|item| json!({"identifier":item.identifier,
        "path":dir.join(format!("{}.bin",item.identifier)),"size":item.size,"sha256":item.sha256})).collect::<Vec<_>>()})
}

/// Keep useful archive granularity: source boundaries and 256-record chunks,
/// at most 16 independently encrypted items. A lone chunk uses the old blob.
fn quilt_record_groups(records: &[Record]) -> Vec<Vec<Record>> {
    let mut groups: Vec<Vec<Record>> = Vec::new();
    for record in records {
        if groups.last().is_none_or(|group| group.len() >= 256 || group.last().is_some_and(|r| r.source != record.source)) && groups.len() < 16 {
            groups.push(Vec::new());
        }
        groups.last_mut().unwrap().push(record.clone());
    }
    groups
}

// `attempts` is a saturating failure counter, not an exhaustion budget.
fn quilt_retry_delay(attempts: u32) -> u64 {
    if attempts <= 8 { 1000 } else { (1000u64 << attempts.saturating_sub(8).min(22)).min(3_600_000) }
}

#[cfg(test)]
mod quilt_tests {
    use super::*;
    #[test]
    fn malformed_prepare_remains_fresh_across_failure_persistence_and_restart() {
        let initial = json!({"seq":1,"kind":0,"request_seq":0,"fingerprint":"", "anchor_index":0,
            "logs":[1],"blob_id":"","root_hash":"","ciphertext_sha256":[1,2],"stream_retention":true,
            "items":[{"identifier":"item-00","size":10,"sha256":"ab"}]});
        let dir = std::env::temp_dir().join(format!("sf121-encoding-{}", rand::random::<u128>()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("pending.json");
        for malformed in [
            json!({"blob_id":"blob","root_hash":"root"}),
            json!({"blob_id":"blob","size":100}),
            json!({"blob_id":"blob","root_hash":42,"size":100}),
            json!({"blob_id":"blob","root_hash":"","size":100}),
            json!({"blob_id":"blob","root_hash":"root","size":0}),
            json!({"blob_id":"blob","root_hash":"root","size":u64::MAX}),
        ] {
            let mut pending: Pending = serde_json::from_value(initial.clone()).unwrap();
            assert!(accept_encoding(&mut pending, &malformed).is_err());
            // The publication error handler persists this in-memory value.
            pending.attempts += 1;
            pending.retry_at_ms = 1000;
            atomic(&path, &serde_json::to_vec(&pending).unwrap()).unwrap();
            let mut restarted: Pending = load(&path).unwrap().unwrap();
            assert!(restarted.blob_id.is_empty());
            assert!(restarted.root_hash.is_empty());
            assert_eq!(restarted.size, None);
            assert_eq!(restarted.logs, vec![1]);
            assert!(restarted.stream_retention, "restart preserves the registration API selection");
            assert!(restarted.registration.is_none());
            accept_encoding(&mut restarted, &json!({"blob_id":"blob","root_hash":"root","size":100})).unwrap();
            assert_eq!(restarted.blob_id, "blob");
            assert_eq!(restarted.root_hash, "root");
            assert_eq!(restarted.size, Some(100));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn retry_rate_stays_bounded_after_long_outages() {
        assert_eq!(quilt_retry_delay(0), 1000);
        assert_eq!(quilt_retry_delay(8), 1000);
        assert_eq!(quilt_retry_delay(9), 2000);
        for failures in [20, 32, 100, u32::MAX] {
            assert_eq!(quilt_retry_delay(failures), 3_600_000);
        }
    }
    #[test]
    fn source_and_record_windows_are_lossless_and_bounded() {
        assert!(quilt_record_groups(&[]).is_empty());
        let records = (0..4096).map(|n| Record { source: format!("component:source{}", n % 25), line: n.to_string() }).collect::<Vec<_>>();
        let groups = quilt_record_groups(&records);
        assert_eq!(groups.len(), 16);
        assert_eq!(groups.iter().map(Vec::len).sum::<usize>(), records.len());
        assert_eq!(groups.into_iter().flatten().map(|r|r.line).collect::<Vec<_>>(), records.iter().map(|r|r.line.clone()).collect::<Vec<_>>());
        let one = vec![Record {source:"daemon".into(),line:"a".into()}; 257];
        assert_eq!(quilt_record_groups(&one).iter().map(Vec::len).collect::<Vec<_>>(), vec![256,1]);
        assert_eq!(quilt_record_groups(&one[..256]).len(), 1); // regular blob
    }
    #[test]
    fn durable_descriptors_retain_ciphertext_identity_across_restart() {
        let dir = std::env::temp_dir().join(format!("sf121-quilt-{}", rand::random::<u128>()));
        std::fs::create_dir(&dir).unwrap();
        let bytes = b"synthetic sealed ciphertext";
        let item = crate::fleet_data::QuiltItem {identifier:"item-00".into(),size:bytes.len() as u64,sha256:hex::encode(Sha256::digest(bytes))};
        atomic(&dir.as_path().join("item-00.bin"), bytes).unwrap();
        atomic(&dir.as_path().join("items.json"), &serde_json::to_vec(&vec![item]).unwrap()).unwrap();
        let restarted: Vec<crate::fleet_data::QuiltItem> = load(&dir.as_path().join("items.json")).unwrap().unwrap();
        let arguments = quilt_arguments(dir.as_path(), &restarted);
        assert_eq!(arguments["items"][0]["size"], bytes.len());
        assert_eq!(arguments["items"][0]["sha256"], hex::encode(Sha256::digest(bytes)));
        assert_eq!(std::fs::read(dir.as_path().join("item-00.bin")).unwrap(),bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
fn encrypt_archive(task: &Task, config: &Config, fleet: &crate::fleet_data::Fleet, kind: u8,
    archive: &Archive, servers: &[([u8; 32], ark_bls12_381::G2Affine)]) -> anyhow::Result<Vec<u8>> {
    archive.validate()?;
    let message = zeroize::Zeroizing::new(serde_json::to_vec(archive)?);
    let signature = task.signer.sign_personal_message(&message)?;
    let plaintext = zeroize::Zeroizing::new(serde_json::to_vec(&telemetry::Envelope { message: STANDARD.encode(&message), signature: STANDARD.encode(signature) })?);
    let mut id = fleet.id.inner().to_vec(); id.extend(fleet.key_epoch.to_le_bytes());
    use rand::RngCore; let mut nonce = [0;16]; rand::rngs::OsRng.fill_bytes(&mut nonce); id.extend(nonce);
    let aad = format!("suifleet/fleet-data/v1/{}/{}/{}/{}",fleet.chain_identifier,fleet.id,archive.seq,kind).into_bytes();
    let ciphertext = crate::seal::encrypt(*Address::from_str(&task.config.type_origin)?.inner(), id, servers, config.threshold, aad, &plaintext)?;
    anyhow::ensure!(ciphertext.len() <= crate::fleet_data::MAX_ARCHIVE, "encrypted archive too large");
    Ok(ciphertext)
}

// ---------------------------------------------------------------------------
// Device log, diagnostics and crash files (opaque storage enabled).
//
// Each bundle is the same signed fleet-data JSON envelope the legacy archive
// encrypted, now queued as an ordinary device data file in a reserved stream
// and published through the opaque item index (anchor_items) under the
// per-device/per-stream Seal identity. The anchor kind selects the chain
// cadence: logs 0 (batch interval), diagnostics 1 and crash 2 (emergency).
// One batch carries files of exactly one kind; routine app files share kind 0.
// ---------------------------------------------------------------------------

/// Reserved data streams for daemon-produced bundles, indexed by anchor kind.
pub const BUNDLE_STREAMS: [&str; 3] = ["logs", "diagnostics", "crash"];
pub fn is_bundle_stream(stream: &str) -> bool { BUNDLE_STREAMS.contains(&stream) }
/// Vendor type of a bundle file: a signed fleet-data envelope (JSON).
pub fn bundle_content_type(stream: &str) -> String { format!("application/vnd.suifleet.{stream}+json") }
/// Cadence class of a queued item. Only daemon bundles in the emergency streams
/// use the emergency cadence; every other file is routine data.
pub fn item_kind(descriptor: &crate::opaque::Metadata) -> u8 {
    match descriptor.stream.as_str() {
        s @ ("diagnostics" | "crash") if descriptor.content_type == bundle_content_type(s) => if s == "diagnostics" { 1 } else { 2 },
        _ => 0,
    }
}
/// Filename-safe UTC name, e.g. `logs_2026-12-01T19-45-07Z.json`.
pub fn bundle_name(stream: &str, at_ms: u64) -> String {
    let t = time::OffsetDateTime::from_unix_timestamp((at_ms / 1000).min(253_402_300_799) as i64)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    format!("{stream}_{:04}-{:02}-{:02}T{:02}-{:02}-{:02}Z.json", t.year(), u8::from(t.month()), t.day(), t.hour(), t.minute(), t.second())
}
/// A bundle normally fits one anchor batch (16 chunks), so a diagnostics or
/// crash answer needs one emergency slot. Only an oversized single log batch
/// or shadow snapshot spills into later batches of the same kind.
pub const MAX_BUNDLE_FILE: usize = 16 * crate::opaque::CHUNK;
/// `{"message":"<base64>","signature":"<base64 of <=98 bytes>"}`
fn envelope_size(message: usize) -> usize { message.div_ceil(3) * 4 + 160 }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Plan { Batch { kind: u8, produce: bool }, Wait(u64) }
#[derive(Debug, Default)]
struct Demand { diagnostics_queued: bool, diagnostics_requested: bool, crash_queued: bool, crash_new: bool }
/// Diagnostics precede crashes; both share the emergency cadence. A queued
/// unpublished answer is published before another is produced, so one request
/// or crash yields at most one outstanding file. Routine data never waits for
/// a closed emergency slot. `None` waits mean the cadence is open now.
fn plan(demand: &Demand, emergency_wait: Option<u64>, routine_wait: Option<u64>) -> Plan {
    let emergency = if demand.diagnostics_queued || demand.diagnostics_requested { Some((1, !demand.diagnostics_queued)) }
        else if demand.crash_queued || demand.crash_new { Some((2, !demand.crash_queued)) } else { None };
    if let Some((kind, produce)) = emergency { if emergency_wait.is_none() { return Plan::Batch { kind, produce }; } }
    let Some(routine) = routine_wait else { return Plan::Batch { kind: 0, produce: true } };
    Plan::Wait(emergency.and(emergency_wait).map_or(routine, |e| e.min(routine)))
}

struct LogBatch { seq: u64, dropped: u64, records: Vec<Record> }
/// Read spooled signed log batches in order, verifying each binding, within a
/// plaintext byte and record budget (always at least one batch).
fn read_log_batches(spool: &telemetry::Spool, fleet: &crate::fleet_data::Fleet, device_id: &str, signer: &str,
    budget: usize, max_records: usize) -> anyhow::Result<Vec<LogBatch>> {
    let mut batches = Vec::new(); let (mut bytes, mut records) = (0usize, 0usize);
    for (seq, path) in spool.pending()? {
        let envelope: telemetry::Envelope = serde_json::from_slice(&std::fs::read(path)?)?;
        let message = zeroize::Zeroizing::new(STANDARD.decode(envelope.message)?);
        let batch: crate::logs::Batch = serde_json::from_slice(&message).map_err(|_| anyhow::anyhow!("invalid archived log batch"))?;
        crate::logs::validate(&batch)?;
        anyhow::ensure!(batch.chain_identifier == fleet.chain_identifier && crate::sui_client::same_id(&batch.registry, &fleet.registry_id.to_string())
            && crate::sui_client::same_id(&batch.device_id, device_id) && crate::sui_client::same_id(&batch.signer, signer), "foreign log spool binding");
        if !batches.is_empty() && (bytes + message.len() > budget || records + batch.records.len() > max_records) { break; }
        bytes += message.len(); records += batch.records.len();
        batches.push(LogBatch { seq, dropped: batch.dropped_lines, records: batch.records.into_iter().map(|r| Record { source: r.source, line: r.line }).collect() });
    }
    Ok(batches)
}
/// Fill a bundle with whole log batches, trimming trailing batches until the
/// signed envelope fits [`MAX_BUNDLE_FILE`] (a lone batch is always kept).
fn assemble(base: &Archive, batches: &[LogBatch], note: Option<&str>) -> anyhow::Result<(Archive, Vec<u64>)> {
    let mut n = batches.len();
    loop {
        let mut archive = base.clone();
        for batch in &batches[..n] {
            archive.records.extend(batch.records.iter().cloned());
            archive.dropped_lines = archive.dropped_lines.max(batch.dropped);
        }
        if let Some(note) = note { if archive.records.len() < 4096 { archive.records.push(Record { source: "daemon".into(), line: note.into() }); } }
        if archive.records.is_empty() { archive.records.push(Record { source: "daemon".into(), line: "Shadow state snapshot".into() }); }
        if n <= 1 || envelope_size(serde_json::to_vec(&archive)?.len()) <= MAX_BUNDLE_FILE {
            archive.validate()?;
            return Ok((archive, batches[..n].iter().map(|b| b.seq).collect()));
        }
        n -= 1;
    }
}
/// The exact envelope the legacy archive encrypted: canonical archive JSON
/// signed by the device key as a Sui personal message.
fn signed_bundle(task: &Task, archive: &Archive) -> anyhow::Result<Vec<u8>> {
    archive.validate()?;
    let message = serde_json::to_vec(archive)?;
    let signature = task.signer.sign_personal_message(&message)?;
    Ok(serde_json::to_vec(&telemetry::Envelope { message: STANDARD.encode(&message), signature: STANDARD.encode(signature) })?)
}

/// Durable hand-off intent: custody moves to the opaque queue first; only then
/// are spooled logs deleted and the request/crash/shadow marked answered.
#[derive(Debug, Serialize, Deserialize)]
struct Produced {
    stream: String, upload: String, logs: Vec<u64>,
    #[serde(default)] request_seq: Option<u64>,
    #[serde(default)] crash: Option<String>,
    #[serde(default)] shadows: Option<String>,
}
/// Finish or discard an interrupted hand-off. Idempotent across restarts.
fn settle_produced(dir: &Path, queue: &crate::opaque::Queue, spool: &telemetry::Spool) -> anyhow::Result<()> {
    let path = dir.join("bundle.json");
    let Some(produced) = load::<Produced>(&path)? else { return Ok(()) };
    if queue.has_upload(&produced.stream, &produced.upload) {
        for (seq, file) in spool.pending()? { if produced.logs.contains(&seq) { std::fs::remove_file(file)?; } }
        std::fs::File::open(dir.join("logs"))?.sync_all()?;
        let mut completed: Completed = load(&dir.join("completed.json"))?.unwrap_or_default();
        if let Some(n) = produced.request_seq { completed.request_seq = completed.request_seq.max(n); }
        if let Some(crash) = produced.crash { completed.crash = crash; }
        if let Some(shadows) = produced.shadows { completed.shadows = shadows; }
        atomic(&dir.join("completed.json"), &serde_json::to_vec(&completed)?)?;
    }
    std::fs::remove_file(&path)?; std::fs::File::open(dir)?.sync_all()?;
    Ok(())
}
fn hand_off(dir: &Path, queue: &mut crate::opaque::Queue, spool: &telemetry::Spool, produced: &Produced, key: &str, bytes: &[u8]) -> anyhow::Result<()> {
    atomic(&dir.join("bundle.json"), &serde_json::to_vec(produced)?)?;
    let result = queue.submit_file(&produced.stream, key, &bundle_content_type(&produced.stream), &produced.upload, bytes);
    // A failed submit queued nothing: settling discards the intent and the
    // logs stay spooled for the next attempt.
    settle_produced(dir, queue, spool)?;
    result
}

async fn chain_now(task: &Task) -> anyhow::Result<u64> {
    let clock = task.sui.object("0x6").await?;
    clock.fields["timestamp_ms"].as_u64().or_else(|| clock.fields["timestamp_ms"].as_str().and_then(|s| s.parse().ok())).ok_or_else(|| anyhow::anyhow!("invalid chain clock"))
}

type EncryptedItems = (Vec<crate::fleet_data::QuiltItem>, Vec<crate::opaque::Index>, Vec<(u64, String, u64)>);
/// Sign and encrypt each queued item under its scoped device/stream identity.
fn encrypt_items(task: &Task, config: &Config, fleet: &crate::fleet_data::Fleet, seq: u64, selected: &[crate::opaque::Item],
    servers: &[([u8; 32], ark_bls12_381::G2Affine)], dir: &Path) -> anyhow::Result<EncryptedItems> {
    let (mut items, mut opaque_items, mut opaque_sources) = (Vec::new(), Vec::new(), Vec::new());
    let mut opaque_index_bytes = 1usize;
    for (n, item) in selected.iter().enumerate() {
        let message = crate::opaque::Message {kind:"fleet-opaque".into(),schema:1,
            chain_identifier:fleet.chain_identifier.clone(),registry:fleet.registry_id.to_string(),
            fleet_id:fleet.id.to_string(),device_id:task.device_id.clone(),signer:task.signer.address(),batch_sequence:seq,item:item.clone()};
        message.validate()?;
        let message = zeroize::Zeroizing::new(serde_json::to_vec(&message)?);
        let signature = task.signer.sign_personal_message(&message)?;
        let plaintext = zeroize::Zeroizing::new(serde_json::to_vec(&telemetry::Envelope {message:STANDARD.encode(&message),signature:STANDARD.encode(signature)})?);
        let mut id = fleet.id.inner().to_vec(); id.extend(fleet.key_epoch.to_le_bytes());
        id.extend(Address::from_str(&task.device_id)?.inner()); id.extend(Sha256::digest(item.descriptor.stream.as_bytes()));
        use rand::RngCore; let mut nonce=[0;16]; rand::rngs::OsRng.fill_bytes(&mut nonce);id.extend(nonce);
        let aad = format!("suifleet/opaque/v1/{}/{}/{}/{}/{}",fleet.chain_identifier,fleet.id,Address::from_str(&task.device_id)?,seq,item.sequence).into_bytes();
        let ciphertext=crate::seal::encrypt(*Address::from_str(&task.config.type_origin)?.inner(),id,servers,config.threshold,aad,&plaintext)?;
        let patch=crate::fleet_data::QuiltItem {identifier:format!("data-{n:02}"),size:ciphertext.len() as u64,sha256:hex::encode(Sha256::digest(&ciphertext))};
        let index=crate::opaque::Index::new(item,&patch)?;index.validate()?;
        // Keep the entire pure vector below the pinned transaction input bound.
        let index_bytes=bcs::to_bytes(&index)?.len()+2;
        if opaque_index_bytes+index_bytes > 8192 { break; }
        opaque_index_bytes+=index_bytes;
        atomic(&dir.join(format!("{}.bin",patch.identifier)),&ciphertext)?;
        opaque_sources.extend(item.source_sequence.map(|source|(item.sequence,item.descriptor.stream.clone(),source)));
        opaque_items.push(index);items.push(patch);
    }
    Ok((items, opaque_items, opaque_sources))
}

/// Choose, produce and encrypt the next opaque batch, or schedule a wait.
#[allow(clippy::too_many_arguments)]
async fn file_batch(task: &Task, config: &Config, schedule: &mut Schedule, fleet_settings: Option<&crate::fleet_settings::Settings>,
    fleet: &crate::fleet_data::Fleet, writer: &crate::fleet_data::Writer, spool: &telemetry::Spool, dir: &Path) -> anyhow::Result<Option<Pending>> {
    settle_produced(dir, &crate::opaque::Queue::open(&task.state_dir)?, spool)?;
    let completed: Completed = load(&dir.join("completed.json"))?.unwrap_or_default();
    let now = chain_now(task).await?;
    let inventory = telemetry::inventory(&task.state_dir);
    let crashed: Vec<_> = inventory.components.iter().filter(|c| matches!(c.phase.as_deref(), Some("broken" | "backoff"))).collect();
    let fingerprint = if crashed.is_empty() { String::new() } else { hex::encode(Sha256::digest(serde_json::to_vec(&crashed)?)) };
    let request_seq = task.sui.requested_diagnostics(&task.config).await?;
    let shadows = task.services.lock().unwrap().health_sources().shadows.map(|store| store.lock().unwrap().snapshot());
    let shadow_fingerprint = match &shadows { Some(s) => hex::encode(Sha256::digest(serde_json::to_vec(s)?)), None => String::new() };
    let shadows_changed = shadows.is_some() && shadow_fingerprint != completed.shadows;
    let (diagnostics_queued, crash_queued) = {
        let queue = crate::opaque::Queue::open(&task.state_dir)?;
        (queue.items().iter().any(|i| item_kind(&i.descriptor) == 1), queue.items().iter().any(|i| item_kind(&i.descriptor) == 2))
    };
    let demand = Demand { diagnostics_queued, diagnostics_requested: request_seq > completed.request_seq,
        crash_queued, crash_new: !fingerprint.is_empty() && fingerprint != completed.crash };
    let wait = |last: Option<u64>, interval: u64| last.filter(|at| now < at.saturating_add(interval)).map(|at| at.saturating_add(interval) - now);
    let routine_interval = crate::fleet_settings::archive_interval_ms(fleet.batch_interval_ms, fleet_settings);
    let (emergency_wait, routine_wait) = (wait(writer.emergency_at_ms, fleet.emergency_interval_ms), wait(writer.batch_at_ms, routine_interval));
    let (kind, produce) = match plan(&demand, emergency_wait, routine_wait) {
        Plan::Wait(ms) => { schedule.next_due = tokio::time::Instant::now() + Duration::from_millis(ms); return Ok(None); }
        Plan::Batch { kind, produce } => (kind, produce),
    };
    // Revisit when the other cadence class can next make progress.
    let emergency_demand = demand.diagnostics_queued || demand.diagnostics_requested || demand.crash_queued || demand.crash_new;
    let next = if kind != 0 { fleet.emergency_interval_ms.min(routine_wait.unwrap_or(0)) }
        else if emergency_demand { routine_interval.min(emergency_wait.unwrap_or(0)) } else { routine_interval };
    schedule.next_due = tokio::time::Instant::now() + Duration::from_millis(next);
    let seq = writer.batch_seq.checked_add(1).filter(|n| *n <= 9_007_199_254_740_991).ok_or_else(|| anyhow::anyhow!("archive sequence exhausted"))?;
    let stream = BUNDLE_STREAMS[kind as usize];
    if produce && (kind != 0 || shadows_changed || !spool.pending()?.is_empty()) {
        let shadow_bytes = match &shadows { Some(s) => serde_json::to_vec(s)?.len(), None => 0 };
        let budget = (MAX_BUNDLE_FILE / 4 * 3).saturating_sub(8192 + shadow_bytes);
        let batches = read_log_batches(spool, fleet, &task.device_id, &task.signer.address(), budget, 4095)?;
        let base = Archive { kind: "fleet-data".into(), chain_identifier: fleet.chain_identifier.clone(),
            registry: fleet.registry_id.to_string(), fleet_id: fleet.id.to_string(), device_id: task.device_id.clone(), signer: task.signer.address(),
            seq, observed_ms: telemetry::now_ms(), reason: stream.into(),
            dropped_lines: spool.dropped().saturating_mul(crate::logs::MAX_RECORDS as u64).min(9_007_199_254_740_991), records: vec![],
            schema: if shadows.is_some() { 2 } else { 1 }, shadows: shadows.clone(), previous_head: None, items: None };
        let note = match kind { 1 => Some("Owner/support diagnostic request observed"), 2 => Some("Supervised component crash observed"), _ => None };
        let (archive, logs) = assemble(&base, &batches, note)?;
        let bytes = signed_bundle(task, &archive)?;
        let upload = hex::encode(Sha256::digest(format!("suifleet/bundle/v1/{}/{}/{}/{stream}/{seq}/{now}/{}",
            fleet.chain_identifier, fleet.id, Address::from_str(&task.device_id)?, rand::random::<u128>())));
        let produced = Produced { stream: stream.into(), upload, logs,
            request_seq: (kind == 1).then_some(request_seq), crash: (kind == 2).then(|| fingerprint.clone()),
            shadows: shadows.is_some().then(|| shadow_fingerprint.clone()) };
        let mut queue = crate::opaque::Queue::open(&task.state_dir)?;
        if let Err(error) = hand_off(dir, &mut queue, spool, &produced, &bundle_name(stream, now), &bytes) {
            // A full spool still publishes older routine custody to free space;
            // an emergency answer retries rather than anchoring nothing.
            if kind != 0 || error.downcast_ref::<crate::streams::StreamError>().is_none_or(|e| e.code != "full") { return Err(error); }
            tracing::warn!("Opaque spool full; log file deferred until queued data is published");
        }
    }
    if kind == 0 { crate::opaque::collect_streams(task, &config.walrus_streams)?; }
    let completed: Completed = load(&dir.join("completed.json"))?.unwrap_or_default();
    let selected: Vec<_> = crate::opaque::Queue::open(&task.state_dir)?.items().iter()
        .filter(|i| item_kind(&i.descriptor) == kind).take(16).cloned().collect();
    if selected.is_empty() {
        anyhow::ensure!(kind == 0, "emergency file missing from the opaque queue");
        schedule.empty = true; schedule.next_due = tokio::time::Instant::now();
        return Ok(None);
    }
    let mut servers = Vec::new();
    for s in &config.key_servers { let server = crate::seal_client::load_key_server(&task.sui, &config.key_server_package, s).await?; servers.push((server.object_id, server.public_key)); }
    let (items, opaque_items, opaque_sources) = encrypt_items(task, config, fleet, seq, &selected, &servers, dir)?;
    anyhow::ensure!(!opaque_items.is_empty(), "opaque batch selected no items");
    // The fleet-policy manifest names the patches only; content lives in the files.
    let manifest = Archive { kind: "fleet-data".into(), chain_identifier: fleet.chain_identifier.clone(),
        registry: fleet.registry_id.to_string(), fleet_id: fleet.id.to_string(), device_id: task.device_id.clone(), signer: task.signer.address(),
        seq, observed_ms: telemetry::now_ms(), reason: stream.into(), dropped_lines: 0, records: vec![],
        schema: 4, shadows: None, previous_head: None, items: Some(items.clone()) };
    let ciphertext = encrypt_archive(task, config, fleet, kind, &manifest, &servers)?;
    atomic(&dir.join("ciphertext.bin"), &ciphertext)?;
    Ok(Some(Pending { seq, kind, request_seq: completed.request_seq,
        // A routine batch never marks a waiting crash answered; a cleared crash
        // resets so a recurrence reports again.
        fingerprint: if fingerprint.is_empty() { String::new() } else { completed.crash.clone() },
        anchor_index: writer.anchor_count, logs: vec![],
        blob_id: String::new(), root_hash: String::new(), ciphertext_sha256: Sha256::digest(&ciphertext).to_vec(),
        registration: None, blob_object_id: None, certificate: None, certification_digest: None, anchor_digest: None,
        previous_head: None, shadows: completed.shadows.clone(), items, size: None, stream_retention: config.stream_retention,
        opaque_items, opaque_sources, attempts: 0, created_ms: telemetry::now_ms(), retry_at_ms: 0 }))
}

/// Local scheduling carries no authority: every due write still revalidates
/// chain cadence and identity. An empty due spool waits for local data without
/// postponing its first archive by a whole batch interval.
pub struct Schedule {
    pub next_due: tokio::time::Instant,
    fingerprint: String,
    empty: bool,
}
impl Default for Schedule {
    fn default() -> Self {
        Self {
            next_due: tokio::time::Instant::now(),
            fingerprint: String::new(),
            empty: false,
        }
    }
}
impl Schedule {
    pub fn wake(&mut self) {
        self.next_due = tokio::time::Instant::now();
        self.empty = false;
    }
}

pub async fn tick(task: &Task, schedule: &mut Schedule, fleet_settings: Option<&crate::fleet_settings::Settings>) -> anyhow::Result<()> {
    let Some(config) = &task.config.archives else {
        return Ok(());
    };
    let settings = task
        .log_settings
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("archives need [logs] collection limits"))?;
    let dir = task.state_dir.join("fleet-data");
    std::fs::create_dir_all(&dir)?;
    let mut spool = telemetry::Spool::open(&dir.join("logs"), settings.buffer_max)?;
    let collector = crate::logs::Task { binding: crate::logs::Binding { chain_identifier: task.sui.manifest().chain_identifier.clone(),
        registry: task.sui.manifest().shared_objects.registry.id.clone(), device_id: task.device_id.clone() },
        // Collection has no network effect. This URL is never used.
        url: "http://127.0.0.1/".parse()?,
        state_dir: task.state_dir.clone(),
        overlay_dir: task.overlay_dir.clone(),
        interval_seconds: settings.interval_seconds,
        max_lines: settings.max_lines_per_interval,
        buffer_max: settings.buffer_max,
        signer: task.signer.clone(),
    };
    collector.collect(&mut spool)?;
    let inventory = telemetry::inventory(&task.state_dir);
    let crashed: Vec<_> = inventory
        .components
        .iter()
        .filter(|c| matches!(c.phase.as_deref(), Some("broken" | "backoff")))
        .collect();
    let shadows = task
        .services
        .lock()
        .unwrap()
        .health_sources()
        .shadows
        .map(|store| store.lock().unwrap().snapshot());
    let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(&(crashed, shadows))?));
    if fingerprint != schedule.fingerprint {
        schedule.fingerprint = fingerprint;
        schedule.wake();
    }
    // Opaque intake and stream writes do not populate the log spool. Keep
    // checking their local queues when opaque exports are enabled.
    if !config.opaque && schedule.empty && spool.pending()?.is_empty() && !dir.join("pending.json").try_exists()? {
        return Ok(());
    }
    if tokio::time::Instant::now() < schedule.next_due {
        return Ok(());
    }
    schedule.empty = false;
    // Retry failures on a bounded cadence, without revalidating every poll.
    schedule.next_due = tokio::time::Instant::now() + Duration::from_secs(60);
    task.sui.validate_deployment().await?;
    task.sui.validate_cap(&task.cap, &task.device_id).await?;
    let (fleet, writer) = task.config.read(&task.sui, &task.device_id).await?;
    let completed: Completed = load(&dir.join("completed.json"))?.unwrap_or_default();
    let pending_path = dir.join("pending.json");
    let mut pending: Pending = if let Some(pending) = load(&pending_path)? { pending } else if config.opaque {
        match file_batch(task, config, schedule, fleet_settings, &fleet, &writer, &spool, &dir).await? {
            Some(pending) => { atomic(&pending_path, &serde_json::to_vec(&pending)?)?; pending }
            None => return Ok(()),
        }
    } else {
        let clock = task.sui.object("0x6").await?;
        let now = clock.fields["timestamp_ms"].as_u64().or_else(|| clock.fields["timestamp_ms"].as_str().and_then(|s| s.parse().ok())).ok_or_else(|| anyhow::anyhow!("invalid chain clock"))?;
        let inventory = telemetry::inventory(&task.state_dir);
        let crashed: Vec<_> = inventory.components.iter().filter(|c| matches!(c.phase.as_deref(), Some("broken" | "backoff"))).collect();
        let fingerprint = if crashed.is_empty() { String::new() } else { hex::encode(Sha256::digest(serde_json::to_vec(&crashed)?)) };
        let request_seq = task.sui.requested_diagnostics(&task.config).await?;
        let diagnostics = request_seq > completed.request_seq;
        let crash = !fingerprint.is_empty() && fingerprint != completed.crash;
        let kind = if diagnostics { 1 } else if crash { 2 } else { 0 };
        // SF-084: with shadows enabled every archive carries their current
        // documents (schema 2), and a change archives on the routine cadence.
        let shadows = task.services.lock().unwrap().health_sources().shadows.map(|store| store.lock().unwrap().snapshot());
        let shadow_fingerprint = match &shadows { Some(s) => hex::encode(Sha256::digest(serde_json::to_vec(s)?)), None => String::new() };
        let shadows_changed = shadows.is_some() && shadow_fingerprint != completed.shadows;
        let shadow_bytes = match &shadows {
            Some(s) => serde_json::to_vec(s)?.len(),
            None => 0,
        };
        let last = if kind != 0 {
            writer.emergency_at_ms
        } else {
            writer.batch_at_ms
        };
        let interval = if kind != 0 {
            fleet.emergency_interval_ms
        } else {
            crate::fleet_settings::archive_interval_ms(fleet.batch_interval_ms, fleet_settings)
        };
        if let Some(at) = last.filter(|at| now < at.saturating_add(interval)) {
            schedule.next_due = tokio::time::Instant::now()
                + Duration::from_millis(at.saturating_add(interval) - now);
            return Ok(());
        }
        schedule.next_due = tokio::time::Instant::now() + Duration::from_millis(interval);
        let mut records = Vec::new();
        let mut logs = Vec::new();
        let mut bytes = 0;
        let mut dropped_lines = spool
            .dropped()
            .saturating_mul(crate::logs::MAX_RECORDS as u64);
        for (seq, path) in spool.pending()? {
            let envelope: telemetry::Envelope = serde_json::from_slice(&std::fs::read(path)?)?;
            let message = zeroize::Zeroizing::new(STANDARD.decode(envelope.message)?);
            let batch: crate::logs::Batch = serde_json::from_slice(&message).map_err(|_| anyhow::anyhow!("invalid archived log batch"))?;
            crate::logs::validate(&batch)?;
            anyhow::ensure!(batch.chain_identifier == fleet.chain_identifier && crate::sui_client::same_id(&batch.registry, &fleet.registry_id.to_string())
                && crate::sui_client::same_id(&batch.device_id,&task.device_id) && crate::sui_client::same_id(&batch.signer,&task.signer.address()), "foreign log spool binding");
            let size = message.len();
            // The shadow snapshot shares the plaintext budget with the logs.
            if bytes + size + shadow_bytes > 2 * 1024 * 1024
                || records.len() + batch.records.len() > 4096
            {
                break;
            }
            bytes += size;
            logs.push(seq);
            dropped_lines = dropped_lines.max(batch.dropped_lines);
            records.extend(batch.records.into_iter().map(|r| Record {
                source: r.source,
                line: r.line,
            }));
        }
        // Legacy archive path only: with opaque storage, file_batch publishes
        // logs/diagnostics/crash bundles as ordinary device data files.
        if records.is_empty() && kind == 0 && !shadows_changed { schedule.empty = true; schedule.next_due = tokio::time::Instant::now(); return Ok(()); }
        if kind != 0 && records.len() < 4096 { records.push(Record { source: "daemon".into(), line: if diagnostics { "Owner/support diagnostic request observed" } else { "Supervised component crash observed" }.into() }); }
        if records.is_empty() { records.push(Record { source: "daemon".into(), line: "Shadow state snapshot".into() }); }
        let seq = writer.batch_seq.checked_add(1).filter(|n| *n <= 9_007_199_254_740_991).ok_or_else(|| anyhow::anyhow!("archive sequence exhausted"))?;
        let previous_head = if config.compact_history {
            Some(task.sui.compact_archive_head(&task.config).await?)
        } else { None };
        let archive = Archive { kind: "fleet-data".into(), chain_identifier: fleet.chain_identifier.clone(),
            registry: fleet.registry_id.to_string(), fleet_id: fleet.id.to_string(), device_id: task.device_id.clone(), signer: task.signer.address(),
            seq, observed_ms: telemetry::now_ms(), reason: ["logs", "diagnostics", "crash"][kind as usize].into(), dropped_lines, records,
            schema: if previous_head.is_some() { 3 } else if shadows.is_some() { 2 } else { 1 }, shadows, previous_head: previous_head.clone(), items: None };
        let mut servers = Vec::new();
        for s in &config.key_servers { let server = crate::seal_client::load_key_server(&task.sui, &config.key_server_package, s).await?; servers.push((server.object_id, server.public_key)); }
        let mut archive = archive;
        let mut items = Vec::new();
        let groups = quilt_record_groups(&archive.records);
        if config.quilt && groups.len() >= 2 {
            // Every patch is a complete, independently signed archive with the
            // same chain sequence. Only the manifest carries history/shadows.
            // The manifest's signed digest list prevents patch substitution.
            for (n, records) in groups.into_iter().enumerate() {
                let mut item = archive.clone();
                item.schema = 1; item.previous_head = None; item.shadows = None;
                item.records = records;
                let ciphertext = encrypt_archive(task, config, &fleet, kind, &item, &servers)?;
                let descriptor = crate::fleet_data::QuiltItem { identifier: format!("item-{n:02}"),
                    size: ciphertext.len() as u64, sha256: hex::encode(Sha256::digest(&ciphertext)) };
                atomic(&dir.join(format!("{}.bin", descriptor.identifier)), &ciphertext)?;
                items.push(descriptor);
            }
            archive.schema = 4; archive.records.clear(); archive.items = Some(items.clone());
        }
        let ciphertext = encrypt_archive(task, config, &fleet, kind, &archive, &servers)?;
        atomic(&dir.join("ciphertext.bin"), &ciphertext)?;
        let pending = Pending { seq, kind, request_seq: if diagnostics { request_seq } else { completed.request_seq }, fingerprint, anchor_index: writer.anchor_count, logs,
            blob_id: String::new(), root_hash: String::new(), ciphertext_sha256: Sha256::digest(&ciphertext).to_vec(),
            registration: None, blob_object_id: None, certificate: None, certification_digest: None, anchor_digest: None, previous_head, shadows: shadow_fingerprint, items, size: None, stream_retention: config.stream_retention,
            opaque_items: vec![], opaque_sources: vec![], attempts: 0, created_ms: telemetry::now_ms(), retry_at_ms: 0 };
        atomic(&pending_path, &serde_json::to_vec(&pending)?)?; pending
    };
    // Never regenerate ciphertext or purchase again after an uncertain submit.
    anyhow::ensure!(pending.size.is_none_or(|size| size > 0 && size <= crate::fleet_data::MAX_ARCHIVE as u64), "invalid pending archive size");
    anyhow::ensure!(Sha256::digest(std::fs::read(dir.join("ciphertext.bin"))?).as_slice() == pending.ciphertext_sha256, "pending ciphertext changed");
    anyhow::ensure!(pending.items.is_empty() || (1..=16).contains(&pending.items.len()), "invalid pending Quilt item count");
    let mut item_bytes = 0u64;
    for item in &pending.items {
        item.validate()?;
        item_bytes += item.size;
        anyhow::ensure!(item_bytes <= crate::fleet_data::MAX_ARCHIVE as u64, "pending Quilt quota exceeded");
        let bytes = std::fs::read(dir.join(format!("{}.bin", item.identifier)))?;
        anyhow::ensure!(bytes.len() as u64 == item.size && hex::encode(Sha256::digest(&bytes)) == item.sha256, "pending Quilt item changed");
    }
    if writer.batch_seq >= pending.seq {
        // A chain anchor, not an execution response, acknowledges completion.
        if pending.previous_head.is_some() {
            task.sui.verify_compact_archive_anchor(&task.config, pending.seq, &pending.ciphertext_sha256).await?;
        } else {
            task.sui.verify_archive_anchor(&task.config, pending.anchor_index, pending.seq, &pending.ciphertext_sha256).await?;
        }
        if !pending.opaque_items.is_empty() {
            task.sui.verify_opaque_items(&task.config,pending.seq,pending.anchor_index,&pending.opaque_items).await?;
            // Advance source checkpoints before queue retirement; retries are idempotent.
            for (_,stream,source) in &pending.opaque_sources {
                let store=task.services.lock().unwrap().health_sources().streams.ok_or_else(||anyhow::anyhow!("opaque source stream unavailable"))?;
                store.lock().unwrap().export_ack(stream,*source,telemetry::now_ms())?;
            }
            crate::opaque::Queue::open(&task.state_dir)?.retire(&pending.opaque_items.iter().map(|i|i.sequence).collect::<Vec<_>>())?;
        }
        for (seq,path) in spool.pending()? { if pending.logs.contains(&seq) { std::fs::remove_file(path)?; } }
        std::fs::File::open(dir.join("logs"))?.sync_all()?;
        atomic(&dir.join("completed.json"), &serde_json::to_vec(&Completed { opaque: !pending.opaque_items.is_empty(), crash: pending.fingerprint, request_seq: pending.request_seq, shadows: pending.shadows, seq: pending.seq, registration: pending.registration, certification: pending.certification_digest, anchor: pending.anchor_digest })?)?;
        for name in ["register.bcs", "certify.bcs", "anchor.bcs", "register.checkpoint", "certify.checkpoint", "anchor.checkpoint"] {
            match std::fs::remove_file(dir.join(name)) { Ok(()) => (), Err(e) if e.kind() == std::io::ErrorKind::NotFound => (), Err(e) => return Err(e.into()) }
        }
        std::fs::File::open(&dir)?.sync_all()?;
        std::fs::remove_file(&pending_path)?; std::fs::File::open(&dir)?.sync_all()?;
        let _ = std::fs::remove_file(dir.join("ciphertext.bin"));
        for item in &pending.items { let _ = std::fs::remove_file(dir.join(format!("{}.bin", item.identifier))); }
        return Ok(());
    }
    // Rate-limit this one immutable batch, including across crashes. Neither
    // elapsed offline time nor failure count permanently disables publication.
    if !pending.items.is_empty() {
        let now = telemetry::now_ms();
        if now < pending.retry_at_ms { return Ok(()); }
        pending.retry_at_ms = now.saturating_add(quilt_retry_delay(pending.attempts));
        atomic(&pending_path, &serde_json::to_vec(&pending)?)?;
    }
    let result: anyhow::Result<()> = async {
    // Formation itself is durable: a timeout/oversize result here retains
    // the selected source mapping and exact encrypted items, not just logs.
    let encoding_fresh = pending.blob_id.is_empty();
    if encoding_fresh {
        anyhow::ensure!(pending.registration.is_none(), "registered archive lost encoding identity");
        let encoded = codec(task, config, &dir, "prepare", quilt_arguments(&dir, &pending.items)).await?;
        accept_encoding(&mut pending, &encoded)?;
        atomic(&pending_path, &serde_json::to_vec(&pending)?)?;
    }
    anyhow::ensure!(crate::seal::parse(&std::fs::read(dir.join("ciphertext.bin"))?)?.key_epoch() == Some(fleet.key_epoch), "pending archive key epoch was revoked; owner recovery required");
    if pending.registration.is_none() {
        if !pending.items.is_empty() && !encoding_fresh {
            let prepared = codec(task, config, &dir, "prepare", quilt_arguments(&dir, &pending.items)).await?;
            anyhow::ensure!(string(&prepared, "blob_id")? == pending.blob_id && string(&prepared,"root_hash")? == pending.root_hash
                && prepared["size"].as_u64() == pending.size, "pending Quilt encoding changed before purchase");
        }
        task.before_write().await?;
        let digest = task.sui.register_archive(&task.config, config, &task.cap, &pending.blob_id, &pending.root_hash,
            pending.size.unwrap_or(std::fs::metadata(dir.join("ciphertext.bin"))?.len()),
            pending.stream_retention.then_some(pending.kind), &dir.join("register.bcs")).await?;
        pending.registration = Some(digest); atomic(&pending_path, &serde_json::to_vec(&pending)?)?;
    }
    if pending.blob_object_id.is_none() {
        let registered = codec(task,config,&dir,"registered",json!({ "digest":pending.registration })).await?;
        pending.blob_object_id = Some(string(&registered,"blob_object_id")?); atomic(&pending_path,&serde_json::to_vec(&pending)?)?;
    }
    let blob = pending.blob_object_id.as_ref().unwrap();
    if pending.certificate.is_none() {
        let result = codec(task,config,&dir,"write",json!({"blob_id":pending.blob_id,"root_hash":pending.root_hash,"blob_object_id":blob})).await?;
        pending.certificate = Some(serde_json::from_value(result)?); atomic(&pending_path,&serde_json::to_vec(&pending)?)?;
    }
    if pending.certification_digest.is_none() {
        task.before_write().await?;
        match task
            .sui
            .certify_archive(
                &task.config,
                config,
                blob,
                pending.certificate.as_ref().unwrap(),
                &dir.join("certify.bcs"),
            )
            .await
        {
            Ok(digest) => pending.certification_digest = Some(digest),
            Err(error) => {
                // Missing signed intent means simulation failed before signing,
                // or effects proved a failed execution. Refresh confirmations
                // for this same blob, never registration or ciphertext. Unknown
                // signed transactions keep their exact certificate/bytes.
                if !dir.join("certify.bcs").try_exists()? {
                    pending.certificate=None;
                    atomic(&pending_path,&serde_json::to_vec(&pending)?)?;
                }
                return Err(error);
            }
        }
        atomic(&pending_path,&serde_json::to_vec(&pending)?)?;
    }
    if pending.anchor_digest.is_none() {
        task.before_write().await?;
        pending.anchor_digest=Some(if !pending.opaque_items.is_empty() {
            task.sui.anchor_opaque_items(&task.config,&task.cap,blob,pending.seq,pending.kind,pending.ciphertext_sha256.clone(),&pending.opaque_items,&dir.join("anchor.bcs")).await?
        } else if let Some(previous) = &pending.previous_head {
            let hash = if previous.is_empty() { vec![] } else { Sha256::digest(previous).to_vec() };
            task.sui.anchor_archive_compact(&task.config,&task.cap,blob,pending.seq,pending.kind,pending.ciphertext_sha256.clone(),hash,&dir.join("anchor.bcs")).await?
        } else {
            task.sui.anchor_archive(&task.config,&task.cap,blob,pending.seq,pending.kind,pending.ciphertext_sha256.clone(),&dir.join("anchor.bcs")).await?
        });
        atomic(&pending_path,&serde_json::to_vec(&pending)?)?;
    }
    Ok(()) // Next tick verifies the anchored record before deleting any spool data.
    }.await;
    if !pending.items.is_empty() && result.is_err() {
        // Count actual failed publication work, never idle/offline ticks. Keep
        // exact purchase/signing checkpoints and retry at most hourly forever.
        pending.attempts = pending.attempts.saturating_add(1);
        pending.retry_at_ms = telemetry::now_ms().saturating_add(quilt_retry_delay(pending.attempts));
        atomic(&pending_path, &serde_json::to_vec(&pending)?)?;
    }
    result
}

/// Persistent categorical status only: errors can quote private upstream data.
pub fn status(state_dir: &Path, blocked: bool) -> anyhow::Result<()> {
    let dir = state_dir.join("fleet-data"); std::fs::create_dir_all(&dir)?;
    let pending: Option<Pending> = load(&dir.join("pending.json"))?;
    atomic(&dir.join("status.json"), &serde_json::to_vec(&json!({"schema":1,"blocked":blocked,"at_ms":telemetry::now_ms(),
        "pending":pending.is_some(),"items":pending.as_ref().map_or(0,|p|p.items.len()),
        "attempts":pending.as_ref().map_or(0,|p|p.attempts),"retry_at_ms":pending.as_ref().map_or(0,|p|p.retry_at_ms)}))?)
}

pub fn health_receipt(state_dir: &Path, seq: u64, digest: &str) -> anyhow::Result<()> {
    let dir=state_dir.join("fleet-data");std::fs::create_dir_all(&dir)?;
    atomic(&dir.join("health.json"), &serde_json::to_vec(&json!({"schema":1,"seq":seq,"digest":digest,"at_ms":telemetry::now_ms()}))?)
}

#[cfg(test)]
mod file_tests {
    use super::*;
    fn descriptor(stream: &str, content_type: &str) -> crate::opaque::Metadata {
        crate::opaque::Metadata {stream:stream.into(),key:"k".into(),content_type:content_type.into(),metadata:Default::default(),
            upload:"ab".repeat(32),chunk:0,chunks:1,total_size:1,size:1,sha256:Sha256::digest([0]).to_vec()}
    }
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", rand::random::<u128>()));
        std::fs::create_dir_all(dir.join("fleet-data")).unwrap(); dir
    }
    fn base(reason: &str) -> Archive {
        Archive { schema: 1, kind: "fleet-data".into(), chain_identifier: "4c78adac".into(), registry: "0x13".into(),
            fleet_id: "0xf1".into(), device_id: "0xd0".into(), signer: "0xa0".into(), seq: 7, observed_ms: 1,
            reason: reason.into(), dropped_lines: 0, records: vec![], shadows: None, previous_head: None, items: None }
    }

    #[test]
    fn names_are_utc_filename_safe_and_typed_per_stream() {
        assert_eq!(bundle_name("logs", 1_796_154_307_999), "logs_2026-12-01T19-45-07Z.json");
        assert_eq!(bundle_name("diagnostics", 0), "diagnostics_1970-01-01T00-00-00Z.json");
        assert_eq!(bundle_name("crash", u64::MAX), "crash_9999-12-31T23-59-59Z.json");
        for stream in BUNDLE_STREAMS {
            let name = bundle_name(stream, 1_796_154_307_000);
            assert!(name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b)) && name.len() <= 256);
            let content_type = bundle_content_type(stream);
            assert_eq!(content_type, format!("application/vnd.suifleet.{stream}+json"));
            assert!(content_type.len() <= 128);
            assert!(crate::streams::valid_name(stream) && is_bundle_stream(stream));
        }
        assert!(!is_bundle_stream("sensor"));
    }

    #[test]
    fn stream_selects_anchor_kind_only_for_daemon_bundles() {
        assert_eq!(item_kind(&descriptor("logs", &bundle_content_type("logs"))), 0);
        assert_eq!(item_kind(&descriptor("diagnostics", &bundle_content_type("diagnostics"))), 1);
        assert_eq!(item_kind(&descriptor("crash", &bundle_content_type("crash"))), 2);
        // App data (including legacy items in a now-reserved name) stays routine.
        assert_eq!(item_kind(&descriptor("diagnostics", "application/octet-stream")), 0);
        assert_eq!(item_kind(&descriptor("crash", &bundle_content_type("diagnostics"))), 0);
        assert_eq!(item_kind(&descriptor("sensor", &bundle_content_type("crash"))), 0);
    }

    #[test]
    fn plan_respects_precedence_cadence_and_single_outstanding_answer() {
        let d = |dq, dr, cq, cn| Demand { diagnostics_queued: dq, diagnostics_requested: dr, crash_queued: cq, crash_new: cn };
        // Nothing urgent: routine when open, otherwise wait for it.
        assert_eq!(plan(&d(false,false,false,false), None, None), Plan::Batch { kind: 0, produce: true });
        assert_eq!(plan(&d(false,false,false,false), None, Some(500)), Plan::Wait(500));
        // A request is answered once: produce, then publish the queued answer
        // (even if newer requests arrive) without producing another.
        assert_eq!(plan(&d(false,true,false,false), None, None), Plan::Batch { kind: 1, produce: true });
        assert_eq!(plan(&d(true,true,false,false), None, None), Plan::Batch { kind: 1, produce: false });
        assert_eq!(plan(&d(true,false,false,false), None, Some(9)), Plan::Batch { kind: 1, produce: false });
        // Diagnostics precede crashes; crashes use kind 2.
        assert_eq!(plan(&d(false,true,false,true), None, None), Plan::Batch { kind: 1, produce: true });
        assert_eq!(plan(&d(false,false,false,true), None, None), Plan::Batch { kind: 2, produce: true });
        assert_eq!(plan(&d(false,false,true,true), None, None), Plan::Batch { kind: 2, produce: false });
        // A closed emergency slot never blocks routine data, and never runs early.
        assert_eq!(plan(&d(false,true,false,false), Some(100), None), Plan::Batch { kind: 0, produce: true });
        assert_eq!(plan(&d(false,true,false,false), Some(100), Some(500)), Plan::Wait(100));
        assert_eq!(plan(&d(false,false,true,false), Some(900), Some(500)), Plan::Wait(500));
        assert_eq!(plan(&d(false,false,false,false), Some(1), Some(500)), Plan::Wait(500));
    }

    #[test]
    fn bundles_keep_whole_batches_notes_and_fit_one_anchor() {
        let batch = |seq, n, dropped| LogBatch { seq, dropped, records: (0..n).map(|i| Record { source: "component:app".into(), line: format!("{seq}-{i} {}", "x".repeat(900)) }).collect() };
        let (archive, logs) = assemble(&base("diagnostics"), &[batch(1, 2, 3), batch(2, 1, 0)], Some("Owner/support diagnostic request observed")).unwrap();
        assert_eq!(logs, vec![1, 2]);
        assert_eq!(archive.records.len(), 4);
        assert_eq!(archive.records.last().unwrap().source, "daemon");
        assert_eq!(archive.dropped_lines, 3);
        assert_eq!(archive.reason, "diagnostics");
        // Oversized spools trim trailing whole batches to fit 16 chunks.
        let many: Vec<_> = (0..20).map(|n| batch(n, 256, 0)).collect();
        let (archive, logs) = assemble(&base("logs"), &many, None).unwrap();
        assert!(!logs.is_empty() && logs.len() < 20 && logs == (0..logs.len() as u64).collect::<Vec<_>>());
        assert!(envelope_size(serde_json::to_vec(&archive).unwrap().len()) <= MAX_BUNDLE_FILE);
        assert_eq!(archive.records.len(), logs.len() * 256);
        // A shadow-only routine file still validates.
        let mut shadow = base("logs"); shadow.schema = 2; shadow.shadows = Some(Default::default());
        let (archive, logs) = assemble(&shadow, &[], None).unwrap();
        assert!(logs.is_empty() && archive.records.len() == 1 && archive.shadows.is_some());
    }

    fn spool_with(dir: &Path, seqs: &[u64]) -> telemetry::Spool {
        let mut spool = telemetry::Spool::open(&dir.join("fleet-data/logs"), 64).unwrap();
        for seq in seqs { spool.push(*seq, &telemetry::Envelope { message: "e30=".into(), signature: "AA==".into() }).unwrap(); }
        spool
    }

    #[test]
    fn hand_off_transfers_custody_then_marks_the_request_answered_once() {
        let dir = temp("bundle-handoff"); let data = dir.join("fleet-data");
        let spool = spool_with(&dir, &[10_000_000_000_000_000_001, 10_000_000_000_000_000_002]);
        let bytes = vec![b'{'; crate::opaque::CHUNK + 5];
        let produced = Produced { stream: "diagnostics".into(), upload: "cd".repeat(32), logs: vec![10_000_000_000_000_000_001],
            request_seq: Some(3), crash: None, shadows: Some("ff".into()) };
        {
            let mut queue = crate::opaque::Queue::open(&dir).unwrap();
            hand_off(&data, &mut queue, &spool, &produced, &bundle_name("diagnostics", 0), &bytes).unwrap();
            // Retrying the same hand-off is a no-op, never a second file.
            hand_off(&data, &mut queue, &spool, &produced, &bundle_name("diagnostics", 0), &bytes).unwrap();
        }
        let queue = crate::opaque::Queue::open(&dir).unwrap();
        assert_eq!(queue.items().len(), 2);
        for item in queue.items() {
            let m = &item.descriptor;
            assert_eq!((m.stream.as_str(), m.key.as_str(), m.content_type.as_str(), m.total_size, m.chunks),
                ("diagnostics", "diagnostics_1970-01-01T00-00-00Z.json", "application/vnd.suifleet.diagnostics+json", bytes.len() as u64, 2));
            assert_eq!(item_kind(m), 1);
        }
        assert_eq!(queue.items().iter().flat_map(|i| i.bytes().unwrap()).collect::<Vec<_>>(), bytes);
        drop(queue);
        assert_eq!(spool.pending().unwrap().iter().map(|p| p.0).collect::<Vec<_>>(), vec![10_000_000_000_000_000_002]);
        let completed: Completed = load(&data.join("completed.json")).unwrap().unwrap();
        assert_eq!((completed.request_seq, completed.shadows.as_str(), completed.crash.as_str()), (3, "ff", ""));
        assert!(!data.join("bundle.json").exists());
        // The answered request no longer produces; the queued answer publishes.
        let queue = crate::opaque::Queue::open(&dir).unwrap();
        let demand = Demand { diagnostics_queued: queue.items().iter().any(|i| item_kind(&i.descriptor) == 1),
            diagnostics_requested: 3 > completed.request_seq, ..Default::default() };
        assert_eq!(plan(&demand, None, None), Plan::Batch { kind: 1, produce: false });
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn interrupted_hand_off_completes_or_discards_on_restart() {
        let dir = temp("bundle-settle"); let data = dir.join("fleet-data");
        let spool = spool_with(&dir, &[10_000_000_000_000_000_001]);
        // Crash after queueing, before bookkeeping: settle finishes it.
        let produced = Produced { stream: "crash".into(), upload: "01".repeat(32), logs: vec![10_000_000_000_000_000_001],
            request_seq: None, crash: Some("fp".into()), shadows: None };
        atomic(&data.join("bundle.json"), &serde_json::to_vec(&produced).unwrap()).unwrap();
        crate::opaque::Queue::open(&dir).unwrap().submit_file("crash", "crash_x.json", &bundle_content_type("crash"), &produced.upload, b"{}").unwrap();
        settle_produced(&data, &crate::opaque::Queue::open(&dir).unwrap(), &spool).unwrap();
        assert!(spool.pending().unwrap().is_empty() && !data.join("bundle.json").exists());
        let completed: Completed = load(&data.join("completed.json")).unwrap().unwrap();
        assert_eq!((completed.crash.as_str(), completed.request_seq), ("fp", 0));
        // Crash before queueing: the intent is discarded and logs stay spooled.
        let spool = spool_with(&dir, &[10_000_000_000_000_000_009]);
        let lost = Produced { stream: "diagnostics".into(), upload: "02".repeat(32), logs: vec![10_000_000_000_000_000_009],
            request_seq: Some(5), crash: None, shadows: None };
        atomic(&data.join("bundle.json"), &serde_json::to_vec(&lost).unwrap()).unwrap();
        settle_produced(&data, &crate::opaque::Queue::open(&dir).unwrap(), &spool).unwrap();
        assert_eq!(spool.pending().unwrap().len(), 1);
        assert!(!data.join("bundle.json").exists());
        assert_eq!(load::<Completed>(&data.join("completed.json")).unwrap().unwrap().request_seq, 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn existing_archive_configs_still_load() {
        let legacy = r#"
            storage_package = "0x1"
            storage_type_origin = "0x1"
            system_id = "0x2"
            walrus_package = "0x3"
            key_server_package = "0x4"
            threshold = 1
            node = "/usr/bin/node"
            codec = "/usr/lib/suifleet/codec.cjs"
            codec_sha256 = "0000000000000000000000000000000000000000000000000000000000000000"
            compact_history = true
            [[key_servers]]
            object_id = "0x5"
        "#;
        let config: Config = toml::from_str(legacy).unwrap();
        config.validate().unwrap();
        assert!(!config.opaque, "legacy archives keep the fleet-policy archive path");
        let files = format!("{legacy}\n");
        let files = files.replace("compact_history = true", "compact_history = true\nquilt = true\nstream_retention = true\nopaque = true\nwalrus_streams = [\"sensor\", \"logs\"]");
        let config: Config = toml::from_str(&files).unwrap();
        // A local stream reusing a reserved name is skipped at export, not a startup failure.
        config.validate().unwrap();
        assert!(config.opaque && config.compact_history);
    }
}
