/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/file-cache.ts
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync, existsSync, utimesSync, symlinkSync, readFileSync, readdirSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  loadFileCache,
  saveFileCache,
  fileCachePath,
  FILE_CACHE_DIR,
  cleanupExpiredCache,
  resetCleanupThrottle,
} from '../utils/file-cache.js';

describe('file-cache', () => {
  let tmpDir: string;
  let cachePath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'file-cache-test-'));
    cachePath = path.join(tmpDir, 'test-cache.json');
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('fileCachePath', () => {
    it('resolves names against FILE_CACHE_DIR', () => {
      expect(fileCachePath('foo.json')).toBe(path.join(FILE_CACHE_DIR, 'foo.json'));
    });
  });

  describe('loadFileCache', () => {
    it('returns null when file does not exist', async () => {
      const result = await loadFileCache(cachePath, 60);
      expect(result).toBeNull();
    });

    it('returns null for malformed JSON', async () => {
      await writeFile(cachePath, 'not json {');
      const result = await loadFileCache(cachePath, 60);
      expect(result).toBeNull();
    });

    it('returns null when timestamp is missing', async () => {
      await writeFile(cachePath, JSON.stringify({ data: 'x' }));
      const result = await loadFileCache(cachePath, 60);
      expect(result).toBeNull();
    });

    it('returns data when within TTL', async () => {
      await saveFileCache(cachePath, { hello: 'world' });
      const result = await loadFileCache<{ hello: string }>(cachePath, 60);
      expect(result?.data).toEqual({ hello: 'world' });
      expect(typeof result?.timestamp).toBe('number');
    });

    it('returns null when entry is older than TTL', async () => {
      const past = Date.now() - 120 * 1000;
      await writeFile(cachePath, JSON.stringify({ data: 'x', timestamp: past }));
      const result = await loadFileCache(cachePath, 60);
      expect(result).toBeNull();
    });
  });

  describe('saveFileCache', () => {
    it('creates parent directory if missing', async () => {
      const nested = path.join(tmpDir, 'a', 'b', 'c', 'cache.json');
      await saveFileCache(nested, { x: 1 });
      const result = await loadFileCache<{ x: number }>(nested, 60);
      expect(result?.data).toEqual({ x: 1 });
    });

    it('writes with 0o600 permissions by default', async () => {
      await saveFileCache(cachePath, { x: 1 });
      const mode = statSync(cachePath).mode & 0o777;
      // Windows exposes a writable flag, not separate owner/group/other permissions.
      expect(mode).toBe(process.platform === 'win32' ? 0o666 : 0o600);
    });

    it('last write wins on the same key', async () => {
      await saveFileCache(cachePath, { v: 1 });
      await saveFileCache(cachePath, { v: 2 });
      const result = await loadFileCache<{ v: number }>(cachePath, 60);
      expect(result?.data).toEqual({ v: 2 });
    });

    it.skipIf(process.platform === 'win32')('does not overwrite a file behind a cache symlink', async () => {
      const target = path.join(tmpDir, 'unrelated.txt');
      writeFileSync(target, 'keep this content');
      symlinkSync(target, cachePath);
      await saveFileCache(cachePath, { x: 1 });
      expect(readFileSync(target, 'utf8')).toBe('keep this content');
      expect((await loadFileCache(cachePath, 60))?.data).toEqual({ x: 1 });
    });

    it('never exposes a truncated entry during concurrent cache refreshes', async () => {
      await saveFileCache(cachePath, { value: 'initial' });
      const a = { value: 'A'.repeat(2 * 1024 * 1024) };
      const b = { value: 'B'.repeat(2 * 1024 * 1024) };
      let finished = false;
      const writers = Promise.all([saveFileCache(cachePath, a), saveFileCache(cachePath, b)])
        .finally(() => { finished = true; });
      const invalid: string[] = [];
      let reads = 0;
      while (!finished) {
        const entry = await loadFileCache<{ value: string }>(cachePath, 60);
        if (!entry || !['initial', a.value, b.value].includes(entry.data.value)) invalid.push('unreadable or partial');
        reads++;
      }
      await writers;
      expect(reads).toBeGreaterThan(0);
      expect(invalid).toEqual([]);
      expect([a.value, b.value]).toContain((await loadFileCache<{ value: string }>(cachePath, 60))?.data.value);
    });

    it('cleans only its own temporary file when publication fails', async () => {
      const directory = path.join(tmpDir, 'blocked.json');
      const unrelated = path.join(tmpDir, 'other.tmp');
      await mkdir(directory);
      writeFileSync(unrelated, 'preserve');
      await saveFileCache(directory, { x: 1 });
      expect(statSync(directory).isDirectory()).toBe(true);
      expect(readFileSync(unrelated, 'utf8')).toBe('preserve');
      expect(readdirSync(tmpDir).sort()).toEqual(['blocked.json', 'other.tmp']);
    });

    it('silently swallows errors on unwritable paths', async () => {
      await expect(
        saveFileCache('/this/dir/cannot/exist/test.json', { x: 1 })
      ).resolves.toBeUndefined();
    });
  });

  describe('cleanupExpiredCache', () => {
    const twoHoursAgoSec = (Date.now() - 7200 * 1000) / 1000;

    beforeEach(() => {
      resetCleanupThrottle();
    });

    it('removes expired files for all 4 cleanable prefixes', async () => {
      const targets = [
        'cache-old.json',
        'codex-usage-old.json',
        'gemini-usage-old.json',
        'zai-usage-old.json',
      ];
      for (const name of targets) {
        const p = path.join(tmpDir, name);
        writeFileSync(p, '{}');
        utimesSync(p, twoHoursAgoSec, twoHoursAgoSec);
      }

      await cleanupExpiredCache(tmpDir);

      for (const name of targets) {
        expect(existsSync(path.join(tmpDir, name))).toBe(false);
      }
    });

    it('preserves non-matching files (e.g., codex-model-cache.json)', async () => {
      const protectedFile = path.join(tmpDir, 'codex-model-cache.json');
      writeFileSync(protectedFile, '{}');
      utimesSync(protectedFile, twoHoursAgoSec, twoHoursAgoSec);

      await cleanupExpiredCache(tmpDir);

      expect(existsSync(protectedFile)).toBe(true);
    });

    it('preserves fresh files even when prefix matches', async () => {
      const freshFile = path.join(tmpDir, 'cache-fresh.json');
      writeFileSync(freshFile, '{}');

      await cleanupExpiredCache(tmpDir);

      expect(existsSync(freshFile)).toBe(true);
    });

    it('throttles repeat calls within the cleanup interval', async () => {
      const f1 = path.join(tmpDir, 'cache-throttle.json');
      writeFileSync(f1, '{}');
      utimesSync(f1, twoHoursAgoSec, twoHoursAgoSec);

      await cleanupExpiredCache(tmpDir);
      expect(existsSync(f1)).toBe(false);

      // Recreate the same expired file; throttle should prevent re-sweep.
      writeFileSync(f1, '{}');
      utimesSync(f1, twoHoursAgoSec, twoHoursAgoSec);

      await cleanupExpiredCache(tmpDir);
      expect(existsSync(f1)).toBe(true);
    });
  });
});
