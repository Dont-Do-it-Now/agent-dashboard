/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/history-parser.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, writeFile, rm, rename, utimes } from 'fs/promises';
import path from 'path';
import os from 'os';

const TEST_DIR = path.join(os.tmpdir(), 'agent-dashboard-history-test-' + process.pid);
const CLAUDE_DIR = path.join(TEST_DIR, '.claude');
const HISTORY_FILE = path.join(CLAUDE_DIR, 'history.jsonl');

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => TEST_DIR };
});

describe('history-parser', () => {
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;

  beforeEach(async () => {
    vi.resetModules();
    // Keep a contributor's own CLAUDE_CONFIG_DIR from redirecting these tests
    delete process.env.CLAUDE_CONFIG_DIR;
    await mkdir(CLAUDE_DIR, { recursive: true });
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    try {
      await rm(TEST_DIR, { recursive: true, force: true });
    } catch { /* ignore */ }
  });

  describe('getLastUserPrompt', () => {
    it('should return null when history file does not exist', async () => {
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('test-session');
      expect(result).toBeNull();
    });

    it('should return last prompt for matching session', async () => {
      const entries = [
        JSON.stringify({ sessionId: 'sess-1', display: 'First prompt', timestamp: '2024-01-01T10:00:00Z' }),
        JSON.stringify({ sessionId: 'sess-1', display: 'Second prompt', timestamp: '2024-01-01T10:05:00Z' }),
        JSON.stringify({ sessionId: 'sess-2', display: 'Other session', timestamp: '2024-01-01T10:06:00Z' }),
      ].join('\n');
      await writeFile(HISTORY_FILE, entries);

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');

      expect(result).not.toBeNull();
      expect(result?.text).toBe('Second prompt');
      expect(result?.timestamp).toBe('2024-01-01T10:05:00Z');
    });

    it('should return null for non-matching session', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1', display: 'Hello', timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-999');
      expect(result).toBeNull();
    });

    it('should collapse whitespace in display text', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1', display: '  Hello\n  World  ', timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');
      expect(result?.text).toBe('Hello World');
    });

    it('should skip entries without display or timestamp', async () => {
      const entries = [
        JSON.stringify({ sessionId: 'sess-1', timestamp: '2024-01-01T10:00:00Z' }),
        JSON.stringify({ sessionId: 'sess-1', display: '', timestamp: '2024-01-01T10:01:00Z' }),
        JSON.stringify({ sessionId: 'sess-1', display: 'Valid', timestamp: '2024-01-01T10:02:00Z' }),
      ].join('\n');
      await writeFile(HISTORY_FILE, entries);

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');
      expect(result?.text).toBe('Valid');
    });

    it('preserves numeric epoch timestamps and skips non-scalar timestamp records', async () => {
      await writeFile(HISTORY_FILE, [
        JSON.stringify({ sessionId: 'sess-1', display: 'Older', timestamp: '2024-01-01T10:00:00Z' }),
        JSON.stringify({ sessionId: 'sess-1', display: 'Numeric epoch', timestamp: 0 }),
        JSON.stringify({ sessionId: 'sess-1', display: 'Bad object', timestamp: { toString: null } }),
        JSON.stringify({ sessionId: 'sess-1', display: 'Bad boolean', timestamp: true }),
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect(await getLastUserPrompt('sess-1')).toEqual({ text: 'Numeric epoch', timestamp: 0 });
    });

    it('should resolve [Pasted text] placeholders from pastedContents', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1',
        display: '[Pasted text #1 +4 lines]',
        pastedContents: { '1': { content: 'Line one\nLine two\nLine three\nLine four' } },
        timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');
      expect(result?.text).toBe('Line one Line two Line three Line four');
    });

    it('should resolve pasted text mixed with typed text', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1',
        display: 'Here is [Pasted text #1 +2 lines] and some more text',
        pastedContents: { '1': { content: 'pasted\ncontent' } },
        timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');
      expect(result?.text).toBe('Here is pasted content and some more text');
    });

    it('should keep placeholder when pastedContents is missing', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1',
        display: '[Pasted text #1 +3 lines]',
        pastedContents: {},
        timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const result = await getLastUserPrompt('sess-1');
      expect(result?.text).toBe('[Pasted text #1 +3 lines]');
    });

    it('finds the active session behind more than one chunk of other prompts', async () => {
      const entry = (sessionId: string, display: string) =>
        JSON.stringify({ sessionId, display, timestamp: '2024-01-01T10:00:00Z' });
      await writeFile(HISTORY_FILE, [
        entry('sess-1', 'Still working'),
        ...Array.from({ length: 90 }, (_, i) => entry('other-' + i, 'x'.repeat(800))),
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('Still working');
    });

    it('skips decoding unrelated prompt records while retaining exact session matching', async () => {
      const target = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const entry = (sessionId: string, display: string) =>
        JSON.stringify({ sessionId, display, timestamp: '2024-01-01T10:00:00Z' });
      await writeFile(HISTORY_FILE, [
        entry(target, 'Expected'),
        ...Array.from({ length: 500 }, (_, i) => entry('other-' + i, 'unrelated synthetic prompt '.repeat(8))),
        entry('other', target), // ID-like text in the prompt is not a match
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const parse = vi.spyOn(JSON, 'parse');
      try {
        expect((await getLastUserPrompt(target))?.text).toBe('Expected');
        const promptParses = parse.mock.calls.filter(([input]) =>
          typeof input === 'string' && input.startsWith('{"sessionId":'));
        expect(promptParses).toHaveLength(2);
      } finally { parse.mockRestore(); }
    });

    it('preserves escaped session IDs and unusual IDs', async () => {
      await writeFile(HISTORY_FILE, [
        '{"sessionId":"\\u0073ess-1","display":"Escaped match","timestamp":"time"}',
        '{"sessionId":"sess-1","sessionId":"other","display":"Duplicate key","timestamp":"time"}',
        JSON.stringify({ sessionId: '세션😀', display: 'Unicode match', timestamp: 'time' }),
        JSON.stringify({ sessionId: 'quote"session', display: 'Quoted match', timestamp: 'time' }),
        JSON.stringify({ sessionId: 'line\n', display: 'Newline match', timestamp: 'time' }),
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('Escaped match');
      expect((await getLastUserPrompt('세션😀'))?.text).toBe('Unicode match');
      expect((await getLastUserPrompt('quote"session'))?.text).toBe('Quoted match');
      expect((await getLastUserPrompt('line\n'))?.text).toBe('Newline match');
    });

    it('assembles large UTF-8 prompt lines across chunk boundaries', async () => {
      const pasted = '한글😀'.repeat(3500);
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1', display: '[Pasted text #1]',
        pastedContents: { '1': { content: pasted } },
        timestamp: '2024-01-01T10:00:00Z',
      }));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe(pasted);
    });

    it('assembles a nearly full-tail pasted prompt without repeatedly copying its incomplete prefix', async () => {
      const pasted = '한글😀'.repeat(22000);
      const fixture = JSON.stringify({sessionId:'sess-long',display:'[Pasted text #1]',
        pastedContents:{'1':{content:pasted}},timestamp:'time'});
      expect(Buffer.byteLength(fixture)).toBeLessThan(256*1024);
      await writeFile(HISTORY_FILE, fixture);
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const concat = vi.spyOn(Buffer,'concat');
      let copied = 0;
      try {
        expect((await getLastUserPrompt('sess-long'))?.text).toBe(pasted);
        copied=concat.mock.calls.reduce((total,[buffers])=>total+buffers.reduce((sum,b)=>sum+b.length,0),0);
      } finally { concat.mockRestore(); }
      expect(copied).toBeLessThanOrEqual(Buffer.byteLength(fixture)+16*1024);
    });

    it('preserves multiline-boundary records and the most recent matching complete prompt', async () => {
      const entry=(sessionId:string,display:string)=>JSON.stringify({sessionId,display,timestamp:'time'});
      const expected='한글🙂'.repeat(3400);
      const records=[entry('sess-1','Older'),entry('other','x'.repeat(20000)),
        entry('sess-1',expected),entry('other','🚀'.repeat(5000)),entry('other','last')];
      await writeFile(HISTORY_FILE,records.join('\r\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe(expected);
      expect((await getLastUserPrompt('other'))?.text).toBe('last');
    });

    it('matches the full-record reference at deterministic varied byte and tail boundaries', async () => {
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      let seed=123;
      const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
      for(let fixture=0;fixture<24;fixture++){
        const wanted='fixture-'+fixture;
        const records=Array.from({length:12},(_,i)=>{
          const matching=i%3===0;
          const text=(i%2?'한글🙂':'a\nx').repeat(random()%3500)+(matching?' target-'+i:'');
          return {matching,text,line:JSON.stringify({sessionId:matching?wanted:'other',display:text,timestamp:'time'})};
        });
        const separator=fixture%2?'\n':'\r\n';
        const body=records.map(r=>r.line).join(separator)+(fixture%3===0?separator:'');
        const limit=Math.max(0,Buffer.byteLength(body)-256*1024);
        let offset=0;
        let expected:string|null=null;
        for(const record of records){
          if(record.matching && (limit===0||offset>limit))expected=record.text.replace(/\s+/g,' ').trim();
          offset+=Buffer.byteLength(record.line+separator);
        }
        await writeFile(HISTORY_FILE,body);
        expect((await getLastUserPrompt(wanted))?.text??null).toBe(expected);
      }
    });

    it('keeps a latest prompt placeholder when malformed pasted metadata cannot be text', async () => {
      const display='Latest [Pasted text #1] and [Pasted text #2]';
      await writeFile(HISTORY_FILE,[
        JSON.stringify({sessionId:'sess-1',display:'Older prompt',timestamp:'old'}),
        JSON.stringify({sessionId:'sess-1',display,pastedContents:{
          '1':{content:{toString:null}},'2':{content:'valid text'}
        },timestamp:'new'})
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect(await getLastUserPrompt('sess-1')).toEqual({
        text:'Latest [Pasted text #1] and valid text',timestamp:'new'
      });
    });

    it('returns null for a prompt beyond the bounded history tail', async () => {
      const entry = (sessionId: string, display: string) =>
        JSON.stringify({ sessionId, display, timestamp: '2024-01-01T10:00:00Z' });
      await writeFile(HISTORY_FILE, [
        entry('sess-1', 'Too old'),
        ...Array.from({ length: 350 }, () => entry('other', 'x'.repeat(1000))),
      ].join('\n'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect(await getLastUserPrompt('sess-1')).toBeNull();
      expect((await getLastUserPrompt('other'))?.text).toBe('x'.repeat(1000));
    });

    it('invalidates cached prompts when a file is replaced at equal size', async () => {
      const entry = (display: string) => JSON.stringify({ sessionId: 'sess-1', display, timestamp: '2024-01-01T10:00:00Z' });
      await writeFile(HISTORY_FILE, entry('Old prompt'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('Old prompt');
      await writeFile(HISTORY_FILE + '.new', entry('New prompt'));
      await rename(HISTORY_FILE + '.new', HISTORY_FILE);
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('New prompt');
    });

    it('invalidates cached prompts on an equal-size in-place edit', async () => {
      const entry = (display: string) => JSON.stringify({ sessionId: 'sess-1', display, timestamp: '2024-01-01T10:00:00Z' });
      await writeFile(HISTORY_FILE, entry('Old prompt'));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('Old prompt');
      await writeFile(HISTORY_FILE, entry('New prompt'));
      await utimes(HISTORY_FILE, new Date(), new Date(Date.now() + 1000));
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('New prompt');
    });

    it('does not publish a history result from a replacement opened after the observed stat', async () => {
      const entry = (display: string) => JSON.stringify({sessionId:'sess-1',display,timestamp:'time'});
      await writeFile(HISTORY_FILE,entry('Old prompt'));
      await writeFile(HISTORY_FILE+'.new',entry('New prompt'));
      const fs=await import('fs/promises');
      const original=(await vi.importActual<typeof import('fs/promises')>('fs/promises')).open;
      const spy=vi.mocked(fs.open).mockClear().mockImplementationOnce(async (...args)=>{
        await rename(HISTORY_FILE+'.new',HISTORY_FILE);
        return original(...args);
      });
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect(await getLastUserPrompt('sess-1')).toBeNull();
      } finally {spy.mockReset();}
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('New prompt');
    });

    it('does not cache a false miss from an inconsistent descriptor under an unchanged path marker', async () => {
      const entry=(sessionId:string)=>JSON.stringify({sessionId,display:'Expected',timestamp:'time'});
      await writeFile(HISTORY_FILE,entry('sess-1'));
      await writeFile(HISTORY_FILE+'.other',entry('sess-2'));
      const fs=await import('fs/promises');
      const original=(await vi.importActual<typeof import('fs/promises')>('fs/promises')).open;
      const spy=vi.mocked(fs.open).mockClear().mockImplementationOnce(()=>original(HISTORY_FILE+'.other','r'));
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect(await getLastUserPrompt('sess-1')).toBeNull();
        expect((await getLastUserPrompt('sess-1'))?.text).toBe('Expected');
        expect(spy.mock.calls).toHaveLength(2);
      } finally {spy.mockReset();}
    });

    it('rejects a same-size edit during an uncached history read', async () => {
      const entry=(display:string)=>JSON.stringify({sessionId:'sess-1',display,timestamp:'time'});
      await writeFile(HISTORY_FILE,entry('Old prompt'));
      const fs=await import('fs/promises');
      const original=(await vi.importActual<typeof import('fs/promises')>('fs/promises')).open;
      const spy=vi.mocked(fs.open).mockClear().mockImplementationOnce(async (...args)=>{
        const fd=await original(...args);
        await writeFile(HISTORY_FILE,entry('New prompt'));
        await utimes(HISTORY_FILE,new Date(),new Date(Date.now()+1000));
        return fd;
      });
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect(await getLastUserPrompt('sess-1')).toBeNull();
      } finally {spy.mockReset();}
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('New prompt');
    });

    it('allows the same file to append while reading only its observed history budget', async () => {
      const entry=(display:string)=>JSON.stringify({sessionId:'sess-1',display,timestamp:'time'});
      await writeFile(HISTORY_FILE,entry('Old prompt')+'\n');
      const fs=await import('fs/promises');
      const original=(await vi.importActual<typeof import('fs/promises')>('fs/promises')).open;
      const spy=vi.mocked(fs.open).mockClear().mockImplementationOnce(async (...args)=>{
        await fs.appendFile(HISTORY_FILE,entry('New prompt')+'\n');
        return original(...args);
      });
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect((await getLastUserPrompt('sess-1'))?.text).toBe('Old prompt');
      } finally {spy.mockReset();}
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('New prompt');
    });

    it('bounds cached misses and preserves recent session lookups', async () => {
      await writeFile(HISTORY_FILE,JSON.stringify({sessionId:'real-fixture',display:'Expected',timestamp:'time'}));
      const fs=await import('fs/promises');
      const spy=vi.mocked(fs.open).mockClear();
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect((await getLastUserPrompt('real-fixture'))?.text).toBe('Expected');
        for(let i=0;i<140;i++)expect(await getLastUserPrompt('missing-'+i)).toBeNull();
        const initial=spy.mock.calls.length;
        expect(await getLastUserPrompt('missing-139')).toBeNull();
        expect(spy.mock.calls.length).toBe(initial);
        expect(await getLastUserPrompt('missing-0')).toBeNull();
        expect(spy.mock.calls.length).toBe(initial+1);
        expect((await getLastUserPrompt('real-fixture'))?.text).toBe('Expected');
        expect(spy.mock.calls.length).toBe(initial+2);
      } finally {spy.mockReset();}
    });

    it('refreshes a cached hit before the bounded history cache evicts older misses', async () => {
      await writeFile(HISTORY_FILE,JSON.stringify({sessionId:'active-fixture',display:'Expected',timestamp:'time'}));
      const fs=await import('fs/promises');
      const spy=vi.mocked(fs.open).mockClear();
      const {getLastUserPrompt}=await import('../utils/history-parser.js');
      try {
        expect((await getLastUserPrompt('active-fixture'))?.text).toBe('Expected');
        for(let i=0;i<120;i++)expect(await getLastUserPrompt('evict-'+i)).toBeNull();
        const before=spy.mock.calls.length;
        expect((await getLastUserPrompt('active-fixture'))?.text).toBe('Expected');
        expect(spy.mock.calls.length).toBe(before);
        for(let i=120;i<150;i++)expect(await getLastUserPrompt('evict-'+i)).toBeNull();
        const after=spy.mock.calls.length;
        expect((await getLastUserPrompt('active-fixture'))?.text).toBe('Expected');
        expect(spy.mock.calls.length).toBe(after);
        expect(await getLastUserPrompt('evict-0')).toBeNull();
        expect(spy.mock.calls.length).toBe(after+1);
      } finally {spy.mockReset();}
    });

    it('should use cached result when file size unchanged', async () => {
      await writeFile(HISTORY_FILE, JSON.stringify({
        sessionId: 'sess-1', display: 'Cached prompt', timestamp: '2024-01-01T10:00:00Z',
      }));

      const { getLastUserPrompt } = await import('../utils/history-parser.js');

      const first = await getLastUserPrompt('sess-1');
      expect(first?.text).toBe('Cached prompt');

      // Second call should hit cache (file unchanged)
      const second = await getLastUserPrompt('sess-1');
      expect(second?.text).toBe('Cached prompt');
    });
  });

  // Issue #81 follow-up: the cache must be keyed by path, not just file size,
  // so switching CLAUDE_CONFIG_DIR mid-process cannot serve stale prompts.
  describe('CLAUDE_CONFIG_DIR (multi-account)', () => {
    const ALT_CLAUDE_DIR = path.join(TEST_DIR, '.claude-max');
    const ALT_HISTORY_FILE = path.join(ALT_CLAUDE_DIR, 'history.jsonl');

    it('does not cache concurrent results under the other account', async () => {
      await mkdir(ALT_CLAUDE_DIR, { recursive: true });
      await writeFile(HISTORY_FILE, JSON.stringify({ sessionId: 'sess-a', display: 'Account A', timestamp: '2024-01-01T10:00:00Z' }));
      await writeFile(ALT_HISTORY_FILE, JSON.stringify({ sessionId: 'sess-b', display: 'Account B', timestamp: '2024-01-01T10:00:00Z' }));
      const { getLastUserPrompt } = await import('../utils/history-parser.js');
      const first = getLastUserPrompt('sess-a');
      process.env.CLAUDE_CONFIG_DIR = ALT_CLAUDE_DIR;
      const second = getLastUserPrompt('sess-b');
      expect((await first)?.text).toBe('Account A');
      expect((await second)?.text).toBe('Account B');
      expect(await getLastUserPrompt('sess-a')).toBeNull();
      delete process.env.CLAUDE_CONFIG_DIR;
      expect(await getLastUserPrompt('sess-b')).toBeNull();
    });

    it('should not serve one account\'s cached prompt for the other when file sizes collide', async () => {
      await mkdir(ALT_CLAUDE_DIR, { recursive: true });
      // Same byte length so size alone cannot distinguish the two files
      const defaultEntry = JSON.stringify({ sessionId: 'sess-1', display: 'From default dir', timestamp: '2024-01-01T10:00:00Z' });
      const relocatedEntry = JSON.stringify({ sessionId: 'sess-1', display: 'From claude-max ', timestamp: '2024-01-01T10:00:00Z' });
      expect(relocatedEntry.length).toBe(defaultEntry.length);
      await writeFile(HISTORY_FILE, defaultEntry);
      await writeFile(ALT_HISTORY_FILE, relocatedEntry);

      const { getLastUserPrompt } = await import('../utils/history-parser.js');

      expect((await getLastUserPrompt('sess-1'))?.text).toBe('From default dir');

      process.env.CLAUDE_CONFIG_DIR = ALT_CLAUDE_DIR;
      expect((await getLastUserPrompt('sess-1'))?.text).toBe('From claude-max');
    });
  });
});
