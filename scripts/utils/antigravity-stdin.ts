/**
 * Antigravity CLI (agy) stdin normalization and quota adapter.
 * Maps agy's statusLine JSON payload fields onto the Claude Code StdinInput shape
 * so existing widgets work without duplicating host-specific logic.
 */

import type { StdinInput, UsageLimits } from '../types.js';

/**
 * Returns true when the statusLine payload originates from Antigravity CLI (agy).
 */
export function isAntigravityHost(stdin: StdinInput): boolean {
  return stdin.product === 'antigravity';
}

/**
 * Normalize Antigravity CLI stdin fields into the canonical StdinInput shape.
 * Non-Antigravity payloads are returned unchanged.
 */
export function normalizeStdinInput(stdin: StdinInput): StdinInput {
  if (!isAntigravityHost(stdin)) {
    return stdin;
  }

  const normalized: StdinInput = { ...stdin };

  if (!normalized.workspace && stdin.cwd) {
    normalized.workspace = { current_dir: stdin.cwd };
  }

  if (normalized.cost && normalized.cost.total_cost_usd === undefined && typeof normalized.cost.total_usd === 'number') {
    normalized.cost = {
      ...normalized.cost,
      total_cost_usd: normalized.cost.total_usd,
    };
  }

  if (!normalized.effort && stdin.model?.effort) {
    normalized.effort = { level: stdin.model.effort };
  }

  if (!normalized.session_name && stdin.conversation_title) {
    normalized.session_name = stdin.conversation_title;
  }

  return normalized;
}

/**
 * Convert Antigravity CLI `stdin.quota` into UsageLimits (`seven_day` bucket)
 * so rate-limit widgets can display weekly quota without calling Anthropic's OAuth API.
 */
export function parseAntigravityQuota(stdin: StdinInput): UsageLimits | null {
  const quota = stdin.quota;
  if (!quota || typeof quota !== 'object') {
    return null;
  }

  const parseEntry = (entry: {
    remaining_fraction?: number;
    reset_time?: string;
    reset_in_seconds?: number;
  } | undefined) => {
    if (!entry || typeof entry.remaining_fraction !== 'number') return null;
    return {
      utilization: Math.max(0, Math.min(100, (1 - entry.remaining_fraction) * 100)),
      resets_at:
        entry.reset_time ??
        (typeof entry.reset_in_seconds === 'number'
          ? new Date(Date.now() + entry.reset_in_seconds * 1000).toISOString()
          : null),
    };
  };

  const fiveHour = parseEntry(quota['gemini-5h']);
  const sevenDay = parseEntry(quota['gemini-weekly']);
  const fiveHourClaude = parseEntry(quota['3p-5h']);
  const sevenDayClaude = parseEntry(quota['3p-weekly']);

  if (!fiveHour && !sevenDay && !fiveHourClaude && !sevenDayClaude) return null;

  return {
    five_hour: fiveHour,
    seven_day: sevenDay,
    seven_day_sonnet: null,
    seven_day_fable: null,
    five_hour_claude: fiveHourClaude,
    seven_day_claude: sevenDayClaude,
  };
}
