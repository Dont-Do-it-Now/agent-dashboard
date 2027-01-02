/**
 * History parser - reads the config dir's history.jsonl for user prompt data
 * Unlike transcript.jsonl, history.jsonl only contains actual user input
 * via the `display` field, excluding skill/command expansions.
 *
 * Caches results by path and file identity, invalidating on edits or replacement.
 * @handbook 3.3-widget-data-sources
 * @tested scripts/__tests__/history-parser.test.ts
 */

import { open, stat } from 'fs/promises';
import { join } from 'path';
import { getClaudeConfigDir } from './config-dir.js';
import type { LastPromptData } from '../types.js';

const CHUNK = 16 * 1024;
const MAX_TAIL = 256 * 1024;
const MAX_CACHED_SESSIONS = 128;

/**
 * Replace [Pasted text #N ...] placeholders in display with actual content
 * from pastedContents. Falls back to original display if content unavailable.
 */
function resolvePastedText(
  display: string,
  pastedContents?: Record<string, { content?: string }>
): string {
  if (!pastedContents) return display;
  return display.replace(
    /\[Pasted text #(\d+)[^\]]*\]/g,
    (match, id: string) => {
      const content = pastedContents[id]?.content;
      return typeof content === 'string' ? content : match;
    }
  );
}

let historyCache: {
  /** Resolved history.jsonl path — CLAUDE_CONFIG_DIR can switch mid-process
   * and file size alone can collide across directories */
  path: string;
  fileSize: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  dev: number;
  /** Cached results keyed by sessionId */
  results: Map<string, LastPromptData | null>;
  /** Avoid touching Map insertion order on repeated reads of the newest ID. */
  lastSessionId?: string;
} | null = null;

function rememberResult(cache: { results: Map<string, LastPromptData | null>; lastSessionId?: string }, sessionId: string, result: LastPromptData | null): void {
  const { results } = cache;
  // Both hits and misses are useful, but an unchanged history file must
  // not retain an unlimited number of arbitrary queried session IDs.
  results.delete(sessionId);
  if (results.size >= MAX_CACHED_SESSIONS) {
    const oldest = results.keys().next();
    if (!oldest.done) results.delete(oldest.value);
  }
  results.set(sessionId, result);
  cache.lastSessionId = sessionId;
}

/**
 * Get the last user prompt from the config dir's history.jsonl.
 * Reads backward in 16 KiB chunks, stopping at the nearest complete match
 * or a 256 KiB tail limit. Results are cached while file identity is unchanged.
 */
export async function getLastUserPrompt(
  sessionId: string
): Promise<LastPromptData | null> {
  try {
    const historyPath = join(getClaudeConfigDir(), 'history.jsonl');
    const fileStat = await stat(historyPath);

    // Invalidate on equal-size edits and replacements as well as appends.
    if (
      historyCache &&
      historyCache.path === historyPath &&
      historyCache.fileSize === fileStat.size &&
      historyCache.mtimeMs === fileStat.mtimeMs &&
      historyCache.ctimeMs === fileStat.ctimeMs &&
      historyCache.ino === fileStat.ino &&
      historyCache.dev === fileStat.dev
    ) {
      const cached = historyCache.results.get(sessionId);
      if (cached !== undefined) {
        if (historyCache.lastSessionId !== sessionId) rememberResult(historyCache, sessionId, cached);
        return cached;
      }
    } else {
      // File changed or config dir switched — invalidate all cached results
      historyCache = {
        path: historyPath, fileSize: fileStat.size, mtimeMs: fileStat.mtimeMs,
        ctimeMs: fileStat.ctimeMs, ino: fileStat.ino, dev: fileStat.dev, results: new Map(),
      };
    }

    // Bind this invocation to its own cache generation before awaiting I/O.
    // A concurrent call for another config directory must never receive its results.
    const cache = historyCache;
    const limit = Math.max(0, fileStat.size - MAX_TAIL);
    const fd = await open(historyPath, 'r');
    try {
      let position = fileStat.size;
      // Retain incomplete leading line segments in reverse order. Large
      // pasted records can span many chunks; concatenate once, when the
      // whole record is known, so we never repeatedly copy its suffix.
      let remainder: Buffer[] = [];
      const completeLine = (fragment: Buffer): Buffer => {
        if (remainder.length === 0) return fragment;
        if (fragment.length) remainder.push(fragment);
        const line = remainder.length === 1 ? remainder[0] : Buffer.concat(remainder.reverse());
        remainder = [];
        return line;
      };
      // A conventional ASCII session ID must occur verbatim in its JSON
      // record unless it is Unicode-escaped. Skip irrelevant records before
      // decoding or parsing; arbitrary IDs and escapes retain the full parser.
      const literalSessionId = sessionId.length > 0 && !/[^A-Za-z0-9_-]/.test(sessionId)
        ? Buffer.from(sessionId) : null;
      const unicodeEscape = Buffer.from('\\u');
      const parse = (line: Buffer): LastPromptData | null => {
        if (!line.length) return null;
        if (literalSessionId && !line.includes(literalSessionId) && !line.includes(unicodeEscape)) return null;
        try {
          const entry = JSON.parse(line.toString('utf8')) as {
            sessionId?: string;
            display?: string;
            pastedContents?: Record<string, { content?: string }>;
            timestamp?: unknown;
          };
          const timestamp = entry.timestamp;
          // History may use an ISO string or Unix epoch milliseconds.
          // Reject other JSON shapes and retain a legitimate numeric zero.
          const hasTimestamp = (typeof timestamp === 'string' && timestamp.trim() !== '')
            || (typeof timestamp === 'number' && Number.isFinite(timestamp));
          if (entry.sessionId === sessionId && entry.display?.trim() && hasTimestamp) {
            const text = resolvePastedText(entry.display, entry.pastedContents);
            return { text: text.replace(/\s+/g, ' ').trim(), timestamp };
          }
        } catch { /* skip malformed lines */ }
        return null;
      };

      let found: LastPromptData | null = null;
      search: while (position > limit) {
        const size = Math.min(CHUNK, position - limit);
        const start = position - size;
        const buffer = Buffer.alloc(size);
        const { bytesRead } = await fd.read(buffer, 0, size, start);
        // The file may have been truncated since stat. Do not cache a
        // partial or zero-filled read as if it were a complete prompt.
        if (bytesRead !== size) return null;
        let end = buffer.length;
        while (end > 0) {
          const newline = buffer.lastIndexOf(0x0a, end - 1);
          if (newline < 0) break;
          const result = parse(completeLine(buffer.subarray(newline + 1, end)));
          if (result) {
            found = result;
            break search;
          }
          end = newline;
        }
        // Only byte zero proves this leading fragment is a complete line.
        // At the bounded tail edge, ignore any unknown-prefix fragment.
        const leading = buffer.subarray(0, end);
        if (start === 0) {
          const result = parse(completeLine(leading));
          if (result) {
            found = result;
            break search;
          }
        } else if (leading.length) {
          remainder.push(leading);
        }
        position = start;
      }

      // The path could have been replaced between stat and open, or the
      // descriptor edited during the read. Validate before caching any hit
      // or miss. Same-descriptor growth is safe for the observed byte budget.
      const opened = await fd.stat();
      if (opened.dev !== fileStat.dev || opened.ino !== fileStat.ino
          || opened.size < fileStat.size
          || (opened.size === fileStat.size && (opened.mtimeMs !== fileStat.mtimeMs
            || opened.ctimeMs !== fileStat.ctimeMs))) {
        return null;
      }
      rememberResult(cache, sessionId, found);
      return found;
    } finally {
      await fd.close();
    }
  } catch { /* file not found or read error */ }

  return null;
}
