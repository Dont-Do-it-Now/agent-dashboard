import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const MAX_SIZE = 64 * 1024;
const MAX_SCAN_ENTRIES = 256;
const RESCAN_INTERVAL_MS = 10_000;
const VALID_STATUSES = new Set(['idle', 'running', 'waiting_for_quota', 'paused', 'completed', 'error']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ponytail: flat module-level cache; per-process isolation sufficient (each MCP server is its own process)
let _cache = new Map();
let _initialized = false;
let _scanning = false;
let _lastScanAt = 0;
let _watcher = null;
const _pendingReads = new Set();

function interopDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agent-interop', 'v1');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'agent-interop', 'v1');
  }
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime) return path.join(runtime, 'agent-interop', 'v1');
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'agent-interop', 'v1');
}

function stripAnsi(value) {
  return typeof value === 'string'
    ? value.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/[\r\n]/g, '')
    : value;
}

function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.schema_version !== 1) return null;
  for (const f of ['plugin', 'provider', 'session_id', 'instance_id', 'sequence', 'updated_at', 'expires_at', 'status']) {
    if (raw[f] == null) return null;
  }
  if (!VALID_STATUSES.has(raw.status)) return null;
  const exp = new Date(raw.expires_at);
  if (!Number.isFinite(exp.getTime()) || exp < new Date()) return null;
  return raw;
}

function isNewer(candidate, current) {
  if (!current) return true;
  const candidateSequence = Number(candidate.sequence);
  const currentSequence = Number(current.sequence);
  if (Number.isFinite(candidateSequence) && Number.isFinite(currentSequence) && candidateSequence !== currentSequence) {
    return candidateSequence > currentSequence;
  }
  return Date.parse(candidate.updated_at) >= Date.parse(current.updated_at);
}

async function readSnapshotAsync(dir, name) {
  if (!UUID_RE.test(name)) return null;
  const fp = path.join(dir, name);
  try {
    const st = await fs.promises.lstat(fp);
    if (st.isSymbolicLink() || st.size > MAX_SIZE) return null;
    const raw = await fs.promises.readFile(fp, 'utf8');
    const snap = validate(JSON.parse(raw));
    return snap && snap.instance_id === name ? snap : null;
  } catch {
    return null;
  }
}

function rememberSnapshot(snap) {
  if (!snap) return;
  const current = _cache.get(snap.session_id);
  if (isNewer(snap, current)) _cache.set(snap.session_id, snap);
}

function scheduleScan() {
  const now = Date.now();
  if (_scanning || now - _lastScanAt < RESCAN_INTERVAL_MS) return;
  _scanning = true;
  _lastScanAt = now;
  const dir = interopDir();
  (async () => {
    try {
      const entries = await fs.promises.readdir(dir);
      let readCount = 0;
      for (const name of entries) {
        if (!UUID_RE.test(name)) continue;
        if (readCount >= MAX_SCAN_ENTRIES) break;
        readCount += 1;
        const snap = await readSnapshotAsync(dir, name);
        if (snap) rememberSnapshot(snap);
      }
    } catch {
      // Missing or unreadable interop directory simply leaves cache empty.
    } finally {
      _scanning = false;
    }
  })();
}

function scheduleSingleRead(dir, name) {
  if (!UUID_RE.test(name) || _pendingReads.has(name)) return;
  _pendingReads.add(name);
  (async () => {
    try {
      const snap = await readSnapshotAsync(dir, name);
      if (snap) rememberSnapshot(snap);
    } finally {
      _pendingReads.delete(name);
    }
  })();
}

function startWatcher() {
  if (_watcher) return;
  const dir = interopDir();
  try {
    _watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
      if (typeof name !== 'string') return;
      scheduleSingleRead(dir, name);
    });
    _watcher.on('error', () => { _watcher = null; });
  } catch {
    // The async scan cache remains usable when watching is unavailable.
  }
}

/** Returns validated, non-expired snapshots matching the given host session_id without blocking. */
export function readInteropSnapshots(sessionId) {
  if (!sessionId) return [];
  if (!_initialized) {
    _initialized = true;
    scheduleScan();
    startWatcher();
  } else if (!_watcher) {
    scheduleScan();
  }
  const snapshot = _cache.get(sessionId);
  if (!snapshot || Date.parse(snapshot.expires_at) < Date.now()) {
    _cache.delete(sessionId);
    return [];
  }
  return [snapshot];
}

/** Formats B&M snapshot fields into display segments per user config. */
export function formatInteropSegments(snap, cfg) {
  if (!snap) return [];
  const fields = Array.isArray(cfg?.fields)
    ? cfg.fields
    : ['mode', 'model', 'effort', 'ctxReduction', 'resume', 'retry'];
  const out = [];
  for (const f of fields) {
    let v;
    if (f === 'mode') {
      v = snap.mode != null ? `Lv.${snap.mode}` : null;
    } else if (f === 'model') {
      v = snap.model?.actual != null ? String(snap.model.actual) : null;
    } else if (f === 'effort') {
      v = snap.model?.effort != null ? String(snap.model.effort) : null;
    } else if (f === 'ctxReduction') {
      const { original_tokens: orig, submitted_tokens: sub, measurement } = snap.context ?? {};
      if (orig > 0 && sub != null) {
        const pct = Math.round((1 - sub / orig) * 100);
        v = `${measurement === 'estimated' ? '~' : ''}${pct}%↓`;
      }
    } else if (f === 'resume') {
      v = snap.resume?.enabled === true ? 'Resume ON' : snap.resume?.enabled === false ? 'Resume OFF' : null;
    } else if (f === 'retry') {
      const at = snap.resume?.retry_at;
      if (at) {
        const ms = new Date(at).getTime() - Date.now();
        v = ms > 0 ? `retry ${Math.ceil(ms / 60000)}m` : 'retry soon';
      }
    }
    if (v != null) out.push(stripAnsi(String(v)));
  }
  return out;
}
