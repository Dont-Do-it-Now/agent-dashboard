import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const PRESETS = new Set(['compact', 'normal', 'detailed']);
const CONFIG_CHECK_TTL_MS = 2000;
let cachedPath = null;
let cachedMtimeMs = null;
let cachedConfig = null;
let lastCheckedAt = 0;

export function defaultConfigPath() {
  if (process.env.AGENT_DASHBOARD_CODEX_CONFIG) {
    return process.env.AGENT_DASHBOARD_CODEX_CONFIG;
  }
  const configRoot = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  return path.join(configRoot, 'agent-dashboard', 'codex-statusline.json');
}

function parseConfig(raw) {
  const parsed = JSON.parse(raw);
  const preset = PRESETS.has(parsed?.preset) ? parsed.preset : 'detailed';
  return {
    preset,
    ...(Array.isArray(parsed?.items) ? { items: parsed.items.filter((item) => typeof item === 'string') } : {}),
    ...(Array.isArray(parsed?.rows) && parsed.rows.every(Array.isArray)
      ? { rows: parsed.rows.map((row) => row.filter((item) => typeof item === 'string')) } : {}),
    emoji: parsed?.emoji !== false,
    limitMode: parsed?.limitMode === 'used' ? 'used' : 'remaining',
    externalProvider: parsed?.externalProvider?.enabled === true
      ? {
          enabled: true,
          fields: Array.isArray(parsed.externalProvider.fields)
            ? parsed.externalProvider.fields.filter(f => typeof f === 'string')
            : undefined,
        }
      : { enabled: false },
  };
}

export function loadConfig() {
  const configPath = defaultConfigPath();
  const now = Date.now();
  if (cachedConfig && cachedPath === configPath && now - lastCheckedAt < CONFIG_CHECK_TTL_MS) {
    return cachedConfig;
  }
  lastCheckedAt = now;
  try {
    const stat = fs.statSync(configPath);
    if (cachedConfig && cachedPath === configPath && cachedMtimeMs === stat.mtimeMs) {
      return cachedConfig;
    }
    const next = parseConfig(fs.readFileSync(configPath, 'utf8'));
    cachedPath = configPath;
    cachedMtimeMs = stat.mtimeMs;
    cachedConfig = next;
    return cachedConfig;
  } catch {
    if (cachedConfig && cachedPath === configPath) return cachedConfig;
    cachedPath = configPath;
    cachedMtimeMs = null;
    cachedConfig = { preset: 'detailed' };
    return cachedConfig;
  }
}
