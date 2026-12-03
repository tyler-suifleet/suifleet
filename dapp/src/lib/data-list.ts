// One list of everything a fleet's devices uploaded: log, diagnostics and crash
// archives plus generic device files (multi-chunk uploads shown once).
import { logFileStream, type Anchor } from './fleet-bulk';
import type { DataRow } from './data-browser';

/** `size`: stored byte length from the fleet's storage record, when known. */
/** `expired`: storage ended (the index entry remains, the data is gone); `endEpoch`: paid-through period. */
export type ArchiveEntry = { device: string; index: number; anchor: Anchor; size?: string; expired?: boolean; endEpoch?: number };
export type UploadKind = 'logs' | 'diagnostics' | 'crash' | 'file';
export type UploadItem = {
  id: string; device: string; kind: UploadKind; atMs: number;
  archive?: ArchiveEntry;
  /** First loaded chunk of a file upload, and every loaded chunk of it. */
  file?: DataRow; parts?: DataRow[];
};
export type UploadFilters = { device: string; kind: '' | UploadKind; search: string };
/** Why logs were sent. Internally the device still files them in its logs/diagnostics/crash streams. */
export const KIND_LABEL: Record<UploadKind, string> = { logs: 'Scheduled', diagnostics: 'Requested', crash: 'Sent by device', file: 'File' };
/** The Type column: every log upload is just "Logs"; the reason is shown beside it. */
export const typeLabel = (kind: UploadKind) => kind === 'file' ? 'File' : 'Logs';

export const archiveKind = (kind: number): UploadKind => kind === 1 ? 'diagnostics' : kind === 2 ? 'crash' : 'logs';
export const archiveId = (e: { device: string; index: number }) => `archive/${e.device}/${e.index}`;
const uploadId = (r: DataRow) => `file/${r.device}/${r.value.stream}/${r.value.upload}`;

export function formatBytes(value: number | bigint | string) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Merge archives and file chunks, filter, and sort newest first. */
export function uploadList(archives: ArchiveEntry[], files: DataRow[], filters: UploadFilters, deviceName: (device: string) => string): UploadItem[] {
  const items = new Map<string, UploadItem>();
  for (const a of archives) {
    const atMs = Number(a.anchor.at_ms);
    items.set(archiveId(a), { id: archiveId(a), device: a.device, kind: archiveKind(Number(a.anchor.kind)), atMs: Number.isFinite(atMs) ? atMs : 0, archive: a });
  }
  for (const row of files) {
    const id = uploadId(row), atMs = Number(row.atMs), existing = items.get(id);
    if (existing?.parts) {
      existing.parts.push(row);
      if (row.value.chunk < existing.file!.value.chunk) existing.file = row;
      existing.atMs = Math.max(existing.atMs, atMs);
    } else items.set(id, { id, device: row.device, kind: logFileStream(row.value.stream, row.value.content_type) ?? 'file', atMs: Number.isFinite(atMs) ? atMs : 0, file: row, parts: [row] });
  }
  const needle = filters.search.trim().toLowerCase();
  return [...items.values()]
    .filter(item => !filters.device || item.device === filters.device)
    .filter(item => !filters.kind || item.kind === filters.kind)
    .filter(item => !needle || searchText(item, deviceName).includes(needle))
    .sort((a, b) => b.atMs - a.atMs || a.id.localeCompare(b.id));
}

function searchText(item: UploadItem, deviceName: (device: string) => string) {
  const parts = [deviceName(item.device), item.device, typeLabel(item.kind), KIND_LABEL[item.kind]];
  if (item.file) {
    const v = item.file.value;
    let metadata = '';
    try { metadata = new TextDecoder().decode(new Uint8Array(v.metadata)); } catch { /* binary metadata is not searchable */ }
    parts.push(v.key, v.stream, v.content_type, metadata);
  }
  return parts.join(' ').toLowerCase();
}

/** The name shown for an upload: its file name, or the archive's type and number. */
export const uploadName = (item: UploadItem) => item.file ? (item.file.value.key || item.file.value.stream) : `Logs #${item.archive?.index ?? ''}`;
/** Stored size in bytes, when known. */
export function uploadSize(item: UploadItem): number | undefined {
  const raw = item.file ? item.file.value.total_size : item.archive?.size;
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export type SortKey = 'name' | 'type' | 'device' | 'uploaded' | 'size';
export type SortOrder = { key: SortKey; dir: 'asc' | 'desc' };
export const DEFAULT_SORT: SortOrder = { key: 'uploaded', dir: 'desc' };
/** Clicking a column sorts by it; clicking it again reverses. Dates and sizes start largest first. */
export const nextSort = (current: SortOrder, key: SortKey): SortOrder =>
  current.key === key ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'uploaded' || key === 'size' ? 'desc' : 'asc' };

/** Stable sort by one column; unknown sizes always go last; ties fall back to newest first. */
export function sortUploads(items: UploadItem[], order: SortOrder, deviceName: (device: string) => string): UploadItem[] {
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const sign = order.dir === 'asc' ? 1 : -1;
  return items.map((item, i) => ({ item, i })).sort((x, y) => {
    const a = x.item, b = y.item;
    let c = 0;
    if (order.key === 'size') {
      const sa = uploadSize(a), sb = uploadSize(b);
      if (sa === undefined || sb === undefined) c = sa === sb ? 0 : sa === undefined ? 1 : -1;
      else c = sign * (sa - sb);
      if (c === 0) c = b.atMs - a.atMs;
      return c || x.i - y.i;
    }
    if (order.key === 'name') c = text(uploadName(a), uploadName(b));
    else if (order.key === 'type') c = text(`${typeLabel(a.kind)} ${KIND_LABEL[a.kind]}`, `${typeLabel(b.kind)} ${KIND_LABEL[b.kind]}`);
    else if (order.key === 'device') c = text(deviceName(a.device), deviceName(b.device));
    else c = a.atMs - b.atMs;
    c *= sign;
    return c || (b.atMs - a.atMs) || x.i - y.i;
  }).map(({ item }) => item);
}

/** Every chunk of a multi-chunk upload has been loaded. */
export const uploadComplete = (item: UploadItem) => !!item.file && !!item.parts && item.parts.length === item.file.value.chunks;

/** A diagnostics request is answered once that device uploads a newer diagnostics archive or file. */
export function pendingDiagnostics(pending: { device: string; atMs: number }[], archives: ArchiveEntry[], files: DataRow[] = []) {
  return pending.filter(p => !archives.some(a => a.device === p.device && Number(a.anchor.kind) === 1 && Number(a.anchor.at_ms) >= p.atMs - 60_000)
    && !files.some(f => f.device === p.device && logFileStream(f.value.stream, f.value.content_type) === 'diagnostics' && Number(f.atMs) >= p.atMs - 60_000));
}

/** The current Walrus storage period's start and length, for turning periods into dates. */
export type EpochClock = { epoch: number; startMs?: number; durationMs: number };
/** When storage period `endEpoch` begins, i.e. when data paid through it stops being kept. */
export function storageEndDate(endEpoch: number, clock: EpochClock | undefined): Date | undefined {
  if (!clock || clock.startMs === undefined || !Number.isFinite(clock.durationMs) || clock.durationMs <= 0) return undefined;
  return new Date(clock.startMs + (endEpoch - clock.epoch) * clock.durationMs);
}
