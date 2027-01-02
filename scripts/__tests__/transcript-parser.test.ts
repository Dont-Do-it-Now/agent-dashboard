/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/transcript-parser.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, writeFile, appendFile, readFile, readdir, rm, rename, utimes } from 'fs/promises';
import path from 'path';
import os from 'os';

describe('transcript-parser', () => {
  const TEST_DIR = path.join(os.tmpdir(), 'agent-dashboard-transcript-test');
  const TEST_FILE = path.join(TEST_DIR, 'transcript.jsonl');

  beforeEach(async () => {
    vi.resetModules();
    await mkdir(TEST_DIR, { recursive: true });
    // Keep the persisted parse state (FILE_CACHE_DIR) inside the test dir, not ~/.cache.
    vi.spyOn(os, 'homedir').mockReturnValue(TEST_DIR);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    try {
      await rm(TEST_DIR, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  async function writeTranscript(entries: object[]): Promise<void> {
    const content = entries.map((e) => JSON.stringify(e)).join('\n');
    await writeFile(TEST_FILE, content, 'utf-8');
  }

  describe('parseTranscript', () => {
    it('should return null for non-existent file', async () => {
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript('/non/existent/file.jsonl');
      expect(result).toBeNull();
    });

    it('should parse empty transcript', async () => {
      await writeFile(TEST_FILE, '', 'utf-8');
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);
      expect(result).not.toBeNull();
      expect(result?.toolUses.size).toBe(0);
    });

    it('should parse transcript entries', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'hello' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:01Z', message: { content: [] } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result).not.toBeNull();
      expect(result?.sessionStartTime).toBeDefined();
    });

    it('should extract tool uses', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          timestamp: '2024-01-01T00:00:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } },
              { type: 'tool_use', id: 'tool-2', name: 'Read', input: { path: '/test' } },
            ],
          },
        },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result?.toolUses.size).toBe(2);
      expect(result?.toolUses.get('tool-1')?.name).toBe('Bash');
      expect(result?.toolUses.get('tool-2')?.name).toBe('Read');
    });

    it('should extract tool results', async () => {
      await writeTranscript([
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tool-1' },
            ],
          },
        },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result?.completedToolCount).toBe(1);
    });

    it('should skip malformed JSON lines', async () => {
      await writeFile(TEST_FILE, '{"valid": true}\n{invalid json\n{"also": "valid"}', 'utf-8');

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      // Should parse valid entries and skip invalid ones
      expect(result).not.toBeNull();
    });

    it('preserves valid status across malformed structured JSONL records', async () => {
      const lines = [
        { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'first prompt' } },
        null, 17, [],
        { type: 'user', timestamp: '2024-01-01T00:00:01Z', message: { content: null } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:02Z', message: { model: 17, content: [
          null, 10, { type: 'tool_use', id: 'synthetic-1', name: 'Read' },
        ] } },
        { type: 'user', timestamp: '2024-01-01T00:00:03Z', message: { content: [
          null, { type: 'tool_result', tool_use_id: 'synthetic-1' },
        ] } },
        { type: 'user', timestamp: '2024-01-01T00:00:04Z', message: { content: [
          null, 'not a block', { type: 'text', text: 'second prompt' },
        ] }, customTitle: 'synthetic-title' },
        { type: 'system', customTitle: [] },
      ];
      await writeFile(TEST_FILE, lines.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8');
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const parsed = await parseTranscript(TEST_FILE);
      expect(parsed?.turns.map((turn) => turn.prompt)).toEqual(['first prompt', 'second prompt']);
      expect(parsed?.turnCount).toBe(2);
      expect(parsed?.completedToolCount).toBe(1);
      expect(parsed?.runningToolIds.size).toBe(0);
      expect(parsed?.sessionName).toBe('synthetic-title');
    });

    it('ignores malformed tool identities and retains only valid file metadata', async () => {
      const marker='synthetic-private-shape';
      const malformed={nested:marker.repeat(2000)};
      await writeTranscript([
        {type:'assistant',timestamp:'2026-01-01T00:00:01Z',message:{content:[
          {type:'tool_use',id:malformed,name:'Read'},
          {type:'tool_use',id:'bad-name',name:malformed},
          {type:'tool_use',id:'write',name:'Write',input:{file_path:malformed}},
          {type:'tool_use',id:'good',name:'Read',input:{file_path:'/fixture/known.txt'}},
        ]}},
        {type:'user',timestamp:'2026-01-01T00:00:02Z',message:{content:[
          {type:'tool_result',tool_use_id:malformed,is_error:true},
          {type:'tool_result',tool_use_id:123,is_error:true},
          {type:'tool_result',tool_use_id:'good'},
        ]}},
      ]);
      const {parseTranscript,getRunningTools}=await import('../utils/transcript-parser.js');
      const parsed=(await parseTranscript(TEST_FILE))!;
      expect([...parsed.toolUses.keys()]).toEqual(['write']);
      expect(getRunningTools(parsed).map(x=>x.name)).toEqual(['Write']);
      expect(parsed.completedToolCount).toBe(1);
      expect(parsed.toolErrorCount).toBe(0);
      expect(JSON.stringify([...parsed.toolUses.values()])).not.toContain(marker);
      vi.resetModules();
      const reopened=await import('../utils/transcript-parser.js');
      expect(reopened.getRunningTools((await reopened.parseTranscript(TEST_FILE))!).map(x=>x.name)).toEqual(['Write']);
    });

    it('does not account tokens or persist nested data for malformed response identities', async () => {
      const marker='synthetic-private-response';
      await writeTranscript([
        {type:'user',timestamp:'2026-01-01T00:00:00Z',message:{content:'fixture'}},
        {type:'assistant',timestamp:'2026-01-01T00:00:01Z',message:{id:'valid',usage:{input_tokens:10,output_tokens:20},content:[]}},
        {type:'assistant',timestamp:'2026-01-01T00:00:02Z',message:{id:{secret:marker.repeat(2000)},stop_reason:{secret:marker},usage:{input_tokens:9000,output_tokens:8000},content:[]}},
      ]);
      const {parseTranscript}=await import('../utils/transcript-parser.js');
      const parsed=(await parseTranscript(TEST_FILE))!;
      expect(parsed.lastRequestId).toBe('valid');
      expect(parsed.sessionConsumedTokens).toBe(30);
      expect(parsed.lastStopReason).toBeUndefined();
      expect(JSON.stringify(parsed)).not.toContain(marker);
    });

    it('advances incremental state once when an appended batch contains null JSON', async () => {
      const first = { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'first prompt' } };
      const second = { type: 'user', timestamp: '2024-01-01T00:00:01Z', message: { content: 'second prompt' } };
      const third = { type: 'user', timestamp: '2024-01-01T00:00:02Z', message: { content: 'third prompt' } };
      await writeFile(TEST_FILE, JSON.stringify(first) + '\n', 'utf8');
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      expect((await parseTranscript(TEST_FILE))?.turnCount).toBe(1);
      await appendFile(TEST_FILE, JSON.stringify(second) + '\nnull\n' + JSON.stringify(third) + '\n', 'utf8');
      for (let n = 0; n < 2; n++) {
        const parsed = await parseTranscript(TEST_FILE);
        expect(parsed?.turnCount).toBe(3);
        expect(parsed?.turns.map((turn) => turn.prompt)).toEqual(['first prompt', 'second prompt', 'third prompt']);
      }
      vi.resetModules();
      const reloaded = await import('../utils/transcript-parser.js');
      expect((await reloaded.parseTranscript(TEST_FILE))?.turnCount).toBe(3);
    });

    it('retains summary across large sequential CRLF records and final non-newline JSON', async () => {
      const rows = [];
      for (let i = 0; i < 120; i++) {
        rows.push(JSON.stringify({
          type: 'user', timestamp: new Date(1704067200000 + i * 3000).toISOString(),
          message: { content: 'prompt ' + i },
        }));
        rows.push(JSON.stringify({
          type: 'assistant', timestamp: new Date(1704067201000 + i * 3000).toISOString(),
          message: { id: 'response-' + i, content: [{ type: 'text', text: 'synthetic '.repeat(1024) }],
            usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' },
        }));
        if (i === 59) rows.push('', '{broken json', 'null');
      }
      await writeFile(TEST_FILE, rows.join('\r\n'), 'utf8');
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const first = await parseTranscript(TEST_FILE);
      expect(first?.turnCount).toBe(120);
      expect(first?.turns.length).toBe(50);
      expect(first?.turns.at(-1)?.prompt).toBe('prompt 119');
      expect(first?.sessionConsumedTokens).toBe(1800);
      await appendFile(TEST_FILE, '\r\n' + JSON.stringify({
        type: 'user', timestamp: '2024-01-01T01:00:00Z', message: { content: 'new prompt' },
      }) + '\r\n');
      const next = await parseTranscript(TEST_FILE);
      expect(next?.turnCount).toBe(121);
      expect(next?.turns.length).toBe(50);
      expect(next?.turns.at(-1)?.prompt).toBe('new prompt');
      expect(next?.sessionConsumedTokens).toBe(1800);
      vi.resetModules();
      const reloaded = await import('../utils/transcript-parser.js');
      expect((await reloaded.parseTranscript(TEST_FILE))?.turnCount).toBe(121);
    });

    it('should extract sessionName from customTitle field', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'hello' }, customTitle: 'my-session' },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result).not.toBeNull();
      expect(result?.sessionName).toBe('my-session');
    });

    it('should overwrite sessionName with later customTitle', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'hello' }, customTitle: 'first-name' },
        { type: 'user', timestamp: '2024-01-01T00:01:00Z', message: { content: 'world' }, customTitle: 'second-name' },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result).not.toBeNull();
      expect(result?.sessionName).toBe('second-name');
    });

    it('should not set sessionName when no customTitle present', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00Z', message: { content: 'hello' } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);

      expect(result).not.toBeNull();
      expect(result?.sessionName).toBeUndefined();
    });
  });

  describe('getRunningTools', () => {
    it('should identify running tools (no result yet)', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          timestamp: '2024-01-01T00:00:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'tool-1', name: 'Bash' },
              { type: 'tool_use', id: 'tool-2', name: 'Read' },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] },
        },
      ]);

      const { parseTranscript, getRunningTools } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const running = getRunningTools(transcript!);

      expect(running).toHaveLength(1);
      expect(running[0].name).toBe('Read');
    });

    it('should return empty array when all tools completed', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash' }] },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] },
        },
      ]);

      const { parseTranscript, getRunningTools } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const running = getRunningTools(transcript!);

      expect(running).toHaveLength(0);
    });
  });

  describe('getCompletedToolCount', () => {
    it('should count completed tools', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'tool-1', name: 'Bash' },
              { type: 'tool_use', id: 'tool-2', name: 'Read' },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tool-2' }] },
        },
      ]);

      const { parseTranscript, getCompletedToolCount } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getCompletedToolCount(transcript!)).toBe(2);
    });
  });

  describe('normalizeTaskStatus', () => {
    it('should normalize status variants', async () => {
      const { normalizeTaskStatus } = await import('../utils/transcript-parser.js');

      expect(normalizeTaskStatus('not_started')).toBe('pending');
      expect(normalizeTaskStatus('running')).toBe('in_progress');
      expect(normalizeTaskStatus('complete')).toBe('completed');
      expect(normalizeTaskStatus('done')).toBe('completed');
      expect(normalizeTaskStatus('pending')).toBe('pending');
      expect(normalizeTaskStatus('in_progress')).toBe('in_progress');
      expect(normalizeTaskStatus('completed')).toBe('completed');
    });

    it('should pass through unknown statuses', async () => {
      const { normalizeTaskStatus } = await import('../utils/transcript-parser.js');

      expect(normalizeTaskStatus('cancelled')).toBe('cancelled');
      expect(normalizeTaskStatus('unknown')).toBe('unknown');
    });
  });

  describe('extractTodoProgress', () => {
    it('should return null when no TodoWrite calls', async () => {
      await writeTranscript([
        { type: 'user', message: { content: 'hello' } },
      ]);

      const { parseTranscript, extractTodoProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(extractTodoProgress(transcript!)).toBeNull();
    });

    it('should extract todo progress from TodoWrite', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'todo-1',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Task 1', status: 'completed' },
                    { content: 'Task 2', status: 'in_progress' },
                    { content: 'Task 3', status: 'pending' },
                  ],
                },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'todo-1' }] },
        },
      ]);

      const { parseTranscript, extractTodoProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTodoProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.completed).toBe(1);
      expect(progress?.total).toBe(3);
      expect(progress?.current?.content).toBe('Task 2');
      expect(progress?.current?.status).toBe('in_progress');
    });

    it('does not fabricate task state on failed create/update, and successful creates remain sequential', async () => {
      const use = (id:string,name:string,input:object) => ({type:'assistant',message:{content:[{type:'tool_use',id,name,input}]}});
      const result = (id:string,fail=false) => ({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error:fail}]}});
      await writeTranscript([
        use('a','TaskCreate',{subject:'Task A',status:'pending'}), result('a'),
        use('bad-create','TaskCreate',{subject:'Not created',status:'completed'}), result('bad-create',true),
        use('bad-update','TaskUpdate',{taskId:'1',subject:'Not renamed',status:'completed'}), result('bad-update',true),
        use('b','TaskCreate',{subject:'Task B',status:'pending'}), result('b'),
        use('good-update','TaskUpdate',{taskId:'2',status:'in_progress'}), result('good-update'),
      ]);
      const first=await import('../utils/transcript-parser.js');
      const parsed=(await first.parseTranscript(TEST_FILE))!;
      expect([...parsed.tasks]).toEqual([['1',{subject:'Task A',status:'pending'}],['2',{subject:'Task B',status:'in_progress'}]]);
      expect(first.extractTaskProgress(parsed)).toEqual({current:{content:'Task A',status:'pending'},completed:0,total:2});
      expect(parsed.pendingTaskCreates.size).toBe(0);
      expect(parsed.pendingTaskUpdates.size).toBe(0);
      expect(parsed.nextTaskId).toBe(3);
      vi.resetModules();
      const reopened=await import('../utils/transcript-parser.js');
      expect(reopened.extractTodoList((await reopened.parseTranscript(TEST_FILE))!)).toEqual([
        {content:'Task A',status:'pending'}, {content:'Task B',status:'in_progress'},
      ]);
    });

    it('should normalize variant statuses in TodoWrite', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'todo-2',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Task A', status: 'done' },
                    { content: 'Task B', status: 'complete' },
                    { content: 'Task C', status: 'running' },
                    { content: 'Task D', status: 'not_started' },
                  ],
                },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'todo-2' }] },
        },
      ]);

      const { parseTranscript, extractTodoProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTodoProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.completed).toBe(2); // done + complete → completed
      expect(progress?.total).toBe(4);
      expect(progress?.current?.content).toBe('Task C');
      expect(progress?.current?.status).toBe('in_progress'); // running → in_progress
    });
  });

  describe('local todo display validation', () => {
    it('keeps valid todo rows and consistent counts in both progress and pane', async () => {
      await writeTranscript([
        {type:'assistant',message:{content:[{type:'tool_use',id:'t',name:'TodoWrite',input:{todos:[
          null, 4, {content:{unsafe:true},status:'pending'}, {content:'bad status',status:{}},
          {content:'completed',status:'done',extra:{discard:'large irrelevant field'}}, {content:'missing status'}, {content:'running',status:'running'},
          {content:'unknown status',status:'custom'}
        ]}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'t'}]}},
      ]);
      const {parseTranscript,extractTodoProgress,extractTodoList}=await import('../utils/transcript-parser.js');
      const result=(await parseTranscript(TEST_FILE))!;
      expect(extractTodoProgress(result)).toEqual({current:{content:'missing status',status:'pending'},completed:1,total:4});
      expect(result.lastTodoWriteInput).toEqual({todos:[
        {content:'completed',status:'completed'},{content:'missing status',status:'pending'},
        {content:'running',status:'in_progress'},{content:'unknown status',status:'custom'}
      ]});
      expect(extractTodoList(result)).toEqual([
        {content:'completed',status:'completed'},{content:'missing status',status:'pending'},
        {content:'running',status:'in_progress'},{content:'unknown status',status:'custom'}
      ]);
      const fallback={...result,lastTodoProgress:undefined,lastTodoWriteInput:{todos:[null,{content:'raw',status:'running'}]}};
      expect(extractTodoProgress(fallback)).toEqual({current:{content:'raw',status:'in_progress'},completed:0,total:1});
      expect(extractTodoList(fallback)).toEqual([{content:'raw',status:'in_progress'}]);
      const copy=extractTodoProgress(result)!;
      copy.completed=99;copy.current!.content='caller mutation';
      expect(extractTodoProgress(result)).toEqual({current:{content:'missing status',status:'pending'},completed:1,total:4});
      vi.resetModules();
      const reopened=await import('../utils/transcript-parser.js');
      const persisted=await reopened.parseTranscript(TEST_FILE);
      expect(reopened.extractTodoProgress(persisted!)).toEqual({current:{content:'missing status',status:'pending'},completed:1,total:4});
    });

    it('keeps a valid task when malformed create and update fields are mixed with it', async () => {
      await writeTranscript([
        {type:'assistant',message:{content:[
          {type:'tool_use',id:'a',name:'TaskCreate',input:{subject:'kept',status:'running'}},
          {type:'tool_use',id:'bad',name:'TaskCreate',input:{subject:{invalid:1},status:'pending'}}
        ]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'a'},{type:'tool_result',tool_use_id:'bad'}]}},
        {type:'assistant',message:{content:[{type:'tool_use',id:'b',name:'TaskUpdate',input:{taskId:'1',subject:{invalid:2},status:{invalid:3}}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'b'}]}},
      ]);
      const {parseTranscript,extractTodoList,extractTaskProgress}=await import('../utils/transcript-parser.js');
      const result=(await parseTranscript(TEST_FILE))!;
      expect(extractTodoList(result)).toEqual([{content:'kept',status:'in_progress'}]);
      expect(extractTaskProgress(result)).toEqual({current:{content:'kept',status:'in_progress'},completed:0,total:1});
    });

    it('does not replace the previous successful todo list with a failed tool result', async () => {
      await writeTranscript([
        {type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'TodoWrite',input:{todos:[{content:'kept',status:'pending'}]}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1'}]}},
        {type:'assistant',message:{content:[{type:'tool_use',id:'t2',name:'TodoWrite',input:{todos:[{content:'failed',status:'completed'}]}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'t2',is_error:true}]}},
      ]);
      const {parseTranscript,extractTodoList}=await import('../utils/transcript-parser.js');
      const result=(await parseTranscript(TEST_FILE))!;
      expect(extractTodoList(result)).toEqual([{content:'kept',status:'pending'}]);
    });
  });

  describe('extractTaskProgress', () => {
    it('should return null when no TaskCreate calls', async () => {
      await writeTranscript([
        { type: 'user', message: { content: 'hello' } },
      ]);

      const { parseTranscript, extractTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(extractTaskProgress(transcript!)).toBeNull();
    });

    it('should extract progress from TaskCreate calls', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tc-1',
                name: 'TaskCreate',
                input: { subject: 'Implement parser', status: 'completed' },
              },
              {
                type: 'tool_use',
                id: 'tc-2',
                name: 'TaskCreate',
                input: { subject: 'Write tests' },
              },
              {
                type: 'tool_use',
                id: 'tc-3',
                name: 'TaskCreate',
                input: { subject: 'Update docs', status: 'pending' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tc-1' },
              { type: 'tool_result', tool_use_id: 'tc-2' },
              { type: 'tool_result', tool_use_id: 'tc-3' },
            ],
          },
        },
      ]);

      const { parseTranscript, extractTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.completed).toBe(1);
      expect(progress?.total).toBe(3);
      // 'Write tests' has no explicit status, defaults to 'pending'
      expect(progress?.current?.content).toBe('Write tests');
      expect(progress?.current?.status).toBe('pending');
    });

    it('should apply TaskUpdate status changes', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tc-1',
                name: 'TaskCreate',
                input: { subject: 'Task A', status: 'pending' },
              },
              {
                type: 'tool_use',
                id: 'tc-2',
                name: 'TaskCreate',
                input: { subject: 'Task B', status: 'pending' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tc-1' },
              { type: 'tool_result', tool_use_id: 'tc-2' },
            ],
          },
        },
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-1',
                name: 'TaskUpdate',
                input: { taskId: '1', status: 'completed' },
              },
              {
                type: 'tool_use',
                id: 'tu-2',
                name: 'TaskUpdate',
                input: { taskId: '2', status: 'in_progress' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tu-1' },
              { type: 'tool_result', tool_use_id: 'tu-2' },
            ],
          },
        },
      ]);

      const { parseTranscript, extractTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.completed).toBe(1);
      expect(progress?.total).toBe(2);
      expect(progress?.current?.content).toBe('Task B');
      expect(progress?.current?.status).toBe('in_progress');
    });

    it('should normalize variant statuses in TaskCreate/TaskUpdate', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tc-1',
                name: 'TaskCreate',
                input: { subject: 'Task A', status: 'not_started' },
              },
              {
                type: 'tool_use',
                id: 'tc-2',
                name: 'TaskCreate',
                input: { subject: 'Task B', status: 'running' },
              },
              {
                type: 'tool_use',
                id: 'tc-3',
                name: 'TaskCreate',
                input: { subject: 'Task C', status: 'done' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tc-1' },
              { type: 'tool_result', tool_use_id: 'tc-2' },
              { type: 'tool_result', tool_use_id: 'tc-3' },
            ],
          },
        },
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-1',
                name: 'TaskUpdate',
                input: { taskId: '1', status: 'complete' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1' }] },
        },
      ]);

      const { parseTranscript, extractTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      // Task A: not_started→pending, then updated to complete→completed
      // Task B: running→in_progress
      // Task C: done→completed
      expect(progress?.completed).toBe(2); // Task A (updated) + Task C
      expect(progress?.total).toBe(3);
      expect(progress?.current?.content).toBe('Task B');
      expect(progress?.current?.status).toBe('in_progress');
    });

    it('should ignore incomplete TaskCreate calls', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tc-1',
                name: 'TaskCreate',
                input: { subject: 'Completed task' },
              },
              {
                type: 'tool_use',
                id: 'tc-2',
                name: 'TaskCreate',
                input: { subject: 'Pending tool result' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tc-1' },
              // tc-2 has no tool_result → still in-flight
            ],
          },
        },
      ]);

      const { parseTranscript, extractTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.total).toBe(1);
    });
  });

  describe('extractTodoOrTaskProgress', () => {
    it('should prefer Tasks API over TodoWrite', async () => {
      await writeTranscript([
        // TodoWrite call
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'todo-1',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Old task', status: 'pending' },
                  ],
                },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'todo-1' }] },
        },
        // TaskCreate call
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tc-1',
                name: 'TaskCreate',
                input: { subject: 'New task', status: 'in_progress' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tc-1' }] },
        },
      ]);

      const { parseTranscript, extractTodoOrTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTodoOrTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      // Should use TaskCreate data, not TodoWrite
      expect(progress?.current?.content).toBe('New task');
      expect(progress?.total).toBe(1);
    });

    it('should fall back to TodoWrite when no TaskCreate calls', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'todo-1',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Legacy task', status: 'completed' },
                    { content: 'Another task', status: 'pending' },
                  ],
                },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'todo-1' }] },
        },
      ]);

      const { parseTranscript, extractTodoOrTaskProgress } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const progress = extractTodoOrTaskProgress(transcript!);

      expect(progress).not.toBeNull();
      expect(progress?.completed).toBe(1);
      expect(progress?.total).toBe(2);
      expect(progress?.current?.content).toBe('Another task');
    });
  });

  describe('extractAgentStatus', () => {
    it('should extract active and completed agents', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'agent-1',
                name: 'Task',
                input: { subagent_type: 'Explore', description: 'Exploring codebase' },
              },
              {
                type: 'tool_use',
                id: 'agent-2',
                name: 'Task',
                input: { subagent_type: 'Plan', description: 'Planning implementation' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'agent-1' }] },
        },
      ]);

      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const status = extractAgentStatus(transcript!);

      expect(status.completed).toBe(1);
      expect(status.active).toHaveLength(1);
      expect(status.active[0].name).toBe('Plan');
      expect(status.active[0].description).toBe('Planning implementation');
    });

    it('keeps valid agent status visible beside malformed local metadata', async () => {
      const oversized = { nested: 'x'.repeat(8192) };
      await writeTranscript([{
        type: 'assistant',
        message: { content: [
          { type: 'tool_use', id: 'bad', name: 'Agent',
            input: { subagent_type: oversized, description: [oversized], model: oversized } },
          { type: 'tool_use', id: 'good', name: 'Task',
            input: { subagent_type: 'Explore', description: 'Inspect', model: 'haiku' } },
          { type: 'tool_use', id: 'partial', name: 'Task',
            input: { subagent_type: 'Plan', description: false, model: 3 } },
        ] },
      }]);
      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = (await parseTranscript(TEST_FILE))!;
      expect(extractAgentStatus(transcript).active).toEqual([
        { name: 'Agent', description: undefined, model: undefined },
        { name: 'Explore', description: 'Inspect', model: 'haiku' },
        { name: 'Plan', description: undefined, model: undefined },
      ]);
      expect(JSON.stringify(transcript.toolUses.get('bad')?.input)).toBe('{}');
      expect(JSON.stringify(transcript.toolUses.get('partial')?.input)).toBe('{"subagent_type":"Plan"}');
    });

    it('does not crash when older in-memory display metadata is malformed', async () => {
      await writeTranscript([{ type: 'assistant', message: { content: [
        { type: 'tool_use', id: 'legacy', name: 'Agent', input: { subagent_type: 'Explore' } },
      ] } }]);
      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = (await parseTranscript(TEST_FILE))!;
      transcript.toolUses.get('legacy')!.input = { subagent_type: {}, description: 12, model: [] };
      expect(extractAgentStatus(transcript).active).toEqual([
        { name: 'Agent', description: undefined, model: undefined },
      ]);
    });

    it('refreshes the display model hints across extractions without changing recorded metadata', async () => {
      await writeTranscript([{ type: 'assistant', message: { content: [
        { type: 'tool_use', id: 'a', name: 'Agent', input: { subagent_type: 'general-purpose' } },
        { type: 'tool_use', id: 'b', name: 'Agent', input: { subagent_type: 'Explore', model: 'haiku' } },
        { type: 'tool_use', id: 'c', name: 'Agent', input: { subagent_type: 'fork', model: 'haiku' } },
      ] } }]);
      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = (await parseTranscript(TEST_FILE))!;
      try {
        vi.stubEnv('CLAUDE_CODE_SUBAGENT_MODEL', 'sonnet');
        vi.stubEnv('CLAUDE_CODE_SUBAGENT_MODEL_FORCE', '0');
        expect(extractAgentStatus(transcript).active.map(a => a.model)).toEqual(['sonnet', 'haiku', undefined]);
        vi.stubEnv('CLAUDE_CODE_SUBAGENT_MODEL', 'opus');
        vi.stubEnv('CLAUDE_CODE_SUBAGENT_MODEL_FORCE', '1');
        expect(extractAgentStatus(transcript).active.map(a => a.model)).toEqual(['opus', 'haiku', undefined]);
        expect(transcript.toolUses.get('b')?.input).toMatchObject({ model: 'haiku' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('should return empty when no agents', async () => {
      await writeTranscript([
        { type: 'user', message: { content: 'hello' } },
      ]);

      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const status = extractAgentStatus(transcript!);

      expect(status.completed).toBe(0);
      expect(status.active).toHaveLength(0);
    });

    it('should track the renamed `Agent` tool and pass through its model parameter', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'agent-1',
                name: 'Agent',
                input: { subagent_type: 'Explore', description: 'Searching', model: 'sonnet' },
              },
              {
                type: 'tool_use',
                id: 'agent-2',
                name: 'Agent',
                input: { subagent_type: 'Plan', description: 'Planning' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'agent-2' }] },
        },
      ]);

      const { parseTranscript, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const status = extractAgentStatus(transcript!);

      expect(status.completed).toBe(1);
      expect(status.active).toEqual([
        { name: 'Explore', description: 'Searching', model: 'sonnet' },
      ]);
    });
  });

  describe('resolveSubagentModel', () => {
    const noEnv = {} as NodeJS.ProcessEnv;

    it('should use the per-invocation model when given', async () => {
      const { resolveSubagentModel } = await import('../utils/transcript-parser.js');
      expect(resolveSubagentModel('Explore', 'sonnet', noEnv)).toBe('sonnet');
      expect(resolveSubagentModel('code-reviewer', 'claude-opus-5', noEnv)).toBe('claude-opus-5');
    });

    it('should return undefined when nothing pins the model (inherits main model)', async () => {
      const { resolveSubagentModel } = await import('../utils/transcript-parser.js');
      expect(resolveSubagentModel('Explore', undefined, noEnv)).toBeUndefined();
      expect(resolveSubagentModel('general-purpose', undefined, noEnv)).toBeUndefined();
      expect(resolveSubagentModel(undefined, undefined, noEnv)).toBeUndefined();
    });

    it('should apply CLAUDE_CODE_SUBAGENT_MODEL only to built-in types without frontmatter', async () => {
      const { resolveSubagentModel } = await import('../utils/transcript-parser.js');
      const env = { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } as NodeJS.ProcessEnv;

      expect(resolveSubagentModel('general-purpose', undefined, env)).toBe('opus');
      expect(resolveSubagentModel('claude', undefined, env)).toBe('opus');
      // Explore/Plan inherit; custom agents may carry their own frontmatter model
      expect(resolveSubagentModel('Explore', undefined, env)).toBeUndefined();
      expect(resolveSubagentModel('Plan', undefined, env)).toBeUndefined();
      expect(resolveSubagentModel('code-reviewer', undefined, env)).toBeUndefined();
      // Per-invocation parameter still beats the env default
      expect(resolveSubagentModel('general-purpose', 'haiku', env)).toBe('haiku');
    });

    it('should let CLAUDE_CODE_SUBAGENT_MODEL_FORCE override everything except fork and Explore', async () => {
      const { resolveSubagentModel } = await import('../utils/transcript-parser.js');
      const env = {
        CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
      } as NodeJS.ProcessEnv;

      expect(resolveSubagentModel('code-reviewer', 'opus', env)).toBe('haiku');
      expect(resolveSubagentModel('general-purpose', undefined, env)).toBe('haiku');
      expect(resolveSubagentModel('Explore', undefined, env)).toBeUndefined();
      expect(resolveSubagentModel('fork', 'opus', env)).toBeUndefined();
    });

    it('should treat fork as always inheriting the parent model', async () => {
      const { resolveSubagentModel } = await import('../utils/transcript-parser.js');
      const env = { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } as NodeJS.ProcessEnv;
      expect(resolveSubagentModel('fork', undefined, env)).toBeUndefined();
      expect(resolveSubagentModel('fork', 'sonnet', noEnv)).toBeUndefined();
    });
  });

  describe('extractToolTarget', () => {
    it('should extract file basename for Read', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Read', { file_path: '/project/src/app.ts' })).toBe('app.ts');
    });

    it('should extract file basename for Write', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Write', { file_path: '/project/index.html' })).toBe('index.html');
    });

    it('should extract file basename for Edit', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Edit', { file_path: '/a/b/c.ts' })).toBe('c.ts');
    });

    it('should extract pattern for Grep', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Grep', { pattern: 'TODO' })).toBe('TODO');
    });

    it('should truncate long pattern for Glob', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      const result = extractToolTarget('Glob', { pattern: 'this-is-a-very-long-pattern-string' });
      expect(result).toHaveLength(21); // 20 chars + '…'
      expect(result).toContain('…');
    });

    it('should extract and truncate Bash command', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Bash', { command: 'npm test' })).toBe('npm test');
      const long = extractToolTarget('Bash', { command: 'this is a very long bash command that exceeds limit' });
      expect(long).toHaveLength(26); // 25 chars + '…'
    });

    it('sanitizes tool targets before truncating visible command and pattern text', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      const cmd = 'abcdefghijklmnopqrstuvwxyz';
      expect(extractToolTarget('Bash', { command: '\x1b[31m' + cmd + '\x1b[0m' }))
        .toBe(cmd.slice(0, 25) + '…');
      expect(extractToolTarget('Grep', { pattern: 'aa\x1b[2Jbb' })).toBe('aabb');
      expect(extractToolTarget('Read', { file_path: '/fixture/한글\x07file.ts' })).toBe('한글 file.ts');
    });

    it('should return undefined for unknown tools', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Agent', { description: 'do stuff' })).toBeUndefined();
    });

    it('should return undefined for null/undefined input', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Read', null)).toBeUndefined();
      expect(extractToolTarget('Read', undefined)).toBeUndefined();
    });

    it('should return undefined when expected field is missing', async () => {
      const { extractToolTarget } = await import('../utils/transcript-parser.js');
      expect(extractToolTarget('Read', { pattern: 'foo' })).toBeUndefined();
      expect(extractToolTarget('Bash', { file_path: '/x' })).toBeUndefined();
    });
  });

  describe('getRunningTools with targets', () => {
    it('should include targets in running tools', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          timestamp: '2026-01-01T00:00:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/project/src/app.ts' } },
              { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } },
            ],
          },
        },
      ]);

      const { parseTranscript, getRunningTools } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const running = getRunningTools(transcript!);

      expect(running).toHaveLength(2);
      expect(running[0].target).toBe('app.ts');
      expect(running[1].target).toBe('npm test');
    });

    it('should have undefined target for tools without extractable input', async () => {
      await writeTranscript([
        {
          type: 'assistant',
          timestamp: '2026-01-01T00:00:00Z',
          message: {
            content: [
              { type: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'do stuff' } },
            ],
          },
        },
      ]);

      const { parseTranscript, getRunningTools } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const running = getRunningTools(transcript!);

      expect(running).toHaveLength(1);
      expect(running[0].target).toBeUndefined();
    });
  });

  describe('getActiveSlashCommand', () => {
    it('should return null when no user messages exist', async () => {
      await writeTranscript([
        { type: 'assistant', timestamp: '2024-01-01T00:00:00Z', message: { content: [] } },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)).toBeNull();
    });

    it('should capture slash command from <command-name> tag', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: {
            content: [
              { type: 'text', text: '<command-name>/superpowers:brainstorming</command-name>\nhelp me think' },
            ],
          },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const active = getActiveSlashCommand(transcript!);

      expect(active).not.toBeNull();
      expect(active?.name).toBe('/superpowers:brainstorming');
      expect(active?.startTime).toBe(new Date('2024-01-01T00:00:00Z').getTime());
    });

    it('should clear active command when a plain user message arrives', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/foo</command-name>' }] },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:05Z',
          message: { content: [{ type: 'text', text: 'just a regular message' }] },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)).toBeNull();
    });

    it('should not clear active command on intervening tool_result-only entries', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/bar</command-name>' }] },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:01Z',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tool-x' }] },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);
      const active = getActiveSlashCommand(transcript!);

      expect(active?.name).toBe('/bar');
    });

    it('should capture a namespace-less command like /foo', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/foo</command-name>' }] },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/foo');
    });

    it('should trim surrounding whitespace inside the command-name tag', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>  /foo:bar  </command-name>' }] },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/foo:bar');
    });

    it('should clear active command when a string-form plain user message arrives', async () => {
      // String-form content (vs array-form) must not be iterated as characters.
      // The active slash command should still be cleared.
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/foo</command-name>' }] },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:05Z',
          message: { content: 'just a regular message' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)).toBeNull();
    });

    it('should capture slash command from string-form <command-name> tag', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: '<command-name>/baz</command-name>  <command-args>x</command-args>' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/baz');
    });

    it('should preserve active command across system lifecycle string entries', async () => {
      // Production Claude Code transcripts emit <local-command-stdout>,
      // <local-command-caveat>, <command-message> etc. as string-form user
      // entries immediately after <command-name>. These are system-injected
      // and must not clear the active slash command.
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: '<command-name>/effort</command-name>' },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:01Z',
          message: { content: '<local-command-stdout>Set effort level to max</local-command-stdout>' },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:02Z',
          message: { content: '<local-command-caveat>Caveat: ...</local-command-caveat>' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/effort');
    });

    it('should preserve active command when content is an empty string', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/foo</command-name>' }] },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:01Z',
          message: { content: '' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/foo');
    });

    it('should preserve active command when <command-name> tag is whitespace-only', async () => {
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: [{ type: 'text', text: '<command-name>/foo</command-name>' }] },
        },
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:01Z',
          message: { content: '<command-name>   </command-name>' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)?.name).toBe('/foo');
    });

    it('should not set activeSlashCommand when tag content lacks a leading slash', async () => {
      // <command-name>just text</command-name> — no leading '/', so it's not a
      // valid slash command. It is also not "plain user text" (the entry opens
      // with a tag), so the active command should stay null.
      await writeTranscript([
        {
          type: 'user',
          timestamp: '2024-01-01T00:00:00Z',
          message: { content: '<command-name>just text</command-name>' },
        },
      ]);

      const { parseTranscript, getActiveSlashCommand } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(getActiveSlashCommand(transcript!)).toBeNull();
    });
  });

  describe('local timestamp validation', () => {
    it('retains valid records and metrics around an uncoercible or malformed timestamp', async () => {
      await writeTranscript([
        { type:'user', timestamp:{toString:null}, message:{content:'bad timestamp'} },
        { type:'user', timestamp:0, message:{content:'epoch prompt'} },
        { type:'assistant', timestamp:1000, message:{id:'a', usage:{output_tokens:100}, content:[{type:'tool_use',id:'t',name:'Read'}]} },
        { type:'assistant', timestamp:['2026-01-01'], message:{id:'a',usage:{output_tokens:100}} },
        { type:'assistant', timestamp:'invalid', message:{id:'a',usage:{output_tokens:100}} },
      ]);
      const {parseTranscript,getRunningTools} = await import('../utils/transcript-parser.js');
      const result = await parseTranscript(TEST_FILE);
      expect(result).not.toBeNull();
      expect(result?.sessionStartTime).toBe(0);
      expect(result?.lastEntryAt).toBe(1000);
      expect(result?.sessionRequestMs).toBe(1000);
      expect(result?.sessionOutputTokens).toBe(100);
      expect(result?.turnCount).toBe(1);
      expect(getRunningTools(result!)[0].startTime).toBe(1000);
    });

    it('does not borrow the earlier request boundary after an untimed user entry', async () => {
      await writeTranscript([
        {type:'user',timestamp:'2026-01-01T00:00:00Z',message:{content:'one'}},
        {type:'assistant',timestamp:'2026-01-01T00:00:01Z',message:{id:'a',usage:{output_tokens:100}}},
        {type:'user',timestamp:'invalid',message:{content:'two'}},
        {type:'assistant',timestamp:'2026-01-01T00:00:05Z',message:{id:'b',usage:{output_tokens:200}}},
      ]);
      const {parseTranscript}=await import('../utils/transcript-parser.js');
      const result=await parseTranscript(TEST_FILE);
      expect(result?.lastRequestDurationMs).toBeUndefined();
      expect(result?.sessionOutputTokens).toBe(100);
      expect(result?.sessionRequestMs).toBe(1000);
      expect(result?.sessionConsumedTokens).toBe(300);
    });

    it('does not shorten a measured response when a delayed record has an earlier timestamp', async () => {
      await writeTranscript([
        {type:'user',timestamp:'2026-01-01T00:00:00Z',message:{content:'prompt'}},
        {type:'assistant',timestamp:'2026-01-01T00:00:05Z',message:{id:'a',usage:{output_tokens:100}}},
        {type:'assistant',timestamp:'2026-01-01T00:00:02Z',message:{id:'a',usage:{output_tokens:120}}},
      ]);
      const {parseTranscript} = await import('../utils/transcript-parser.js');
      const result=await parseTranscript(TEST_FILE);
      expect(result?.lastRequestDurationMs).toBe(5000);
      expect(result?.sessionRequestMs).toBe(5000);
      expect(result?.sessionOutputTokens).toBe(120);
      expect(result?.turns[0].lastAt).toBe(Date.parse('2026-01-01T00:00:05Z'));
    });
  });

  describe('token accounting', () => {
    // A response streams in as several records sharing one message id, and the usage
    // block repeats on each — the leading ones usually carry output_tokens: 0, with
    // the real count on the last. Marking an id as counted on first sight would bank
    // the zeroes and drop the response, so the accumulator only counts non-zero values.
    it('counts a response once, at its non-zero value', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 0 } } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:06.000Z', message: { id: 'msg_a', usage: { output_tokens: 1200 } } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:06.100Z', message: { id: 'msg_a', usage: { output_tokens: 1200 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionOutputTokens).toBe(1200);
    });

    it('sums output tokens and spans across responses', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'one' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 100 } } },
        { type: 'user', timestamp: '2024-01-01T00:00:10.000Z', message: { content: 'two' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:15.000Z', message: { id: 'msg_b', usage: { output_tokens: 200 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionOutputTokens).toBe(300);
      expect(transcript!.sessionRequestMs).toBe(10000);
    });

    // The span must start at the turn that triggered the request. A response's own
    // first-to-last record gap covers only the tail of the stream and would overstate
    // the rate several-fold.
    it('measures the newest response from the preceding turn', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'one' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 100 } } },
        { type: 'user', timestamp: '2024-01-01T00:00:10.000Z', message: { content: 'two' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:12.000Z', message: { id: 'msg_b', usage: { output_tokens: 400 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestOutput).toBe(400);
      // 00:00:10 → 00:00:12, not 00:00:12 minus the response's own first record.
      expect(transcript!.lastRequestDurationMs).toBe(2000);
    });

    it('keeps the newest response when an earlier one had more output', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'one' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 900 } } },
        { type: 'user', timestamp: '2024-01-01T00:00:10.000Z', message: { content: 'two' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:11.000Z', message: { id: 'msg_b', usage: { output_tokens: 50 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestOutput).toBe(50);
      expect(transcript!.lastRequestDurationMs).toBe(1000);
      // ...while the session total still holds both.
      expect(transcript!.sessionOutputTokens).toBe(950);
    });

    it('leaves the span unset when no turn precedes the response', async () => {
      await writeTranscript([
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 100 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestOutput).toBe(100);
      expect(transcript!.lastRequestDurationMs).toBeUndefined();
    });

    it('excludes an unmeasured response from both session totals', async () => {
      await writeTranscript([
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 100 } } },
        { type: 'user', timestamp: '2024-01-01T00:00:10.000Z', message: { content: 'two' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:12.000Z', message: { id: 'msg_b', usage: { output_tokens: 400 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionOutputTokens).toBe(400);
      expect(transcript!.sessionRequestMs).toBe(2000);
    });

    // Only user entries (prompt / tool_result) start a request; a system or attachment
    // entry between the trigger and the response must not shorten the span.
    it('ignores non-user entries when finding the request start', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'system', timestamp: '2024-01-01T00:00:03.000Z', content: 'retrying' },
        { type: 'assistant', timestamp: '2024-01-01T00:00:04.000Z', message: { id: 'msg_a', usage: { output_tokens: 400 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestDurationMs).toBe(4000);
    });

    // With streaming tool execution a tool_result can be written before the rest of
    // the same response; the response's start must stay pinned.
    it('keeps the request start pinned when a tool_result interleaves its records', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:02.000Z', message: { id: 'msg_a', usage: { output_tokens: 0 } } },
        { type: 'user', timestamp: '2024-01-01T00:00:03.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:04.000Z', message: { id: 'msg_a', usage: { output_tokens: 800 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestDurationMs).toBe(4000);
      expect(transcript!.sessionOutputTokens).toBe(800);
      expect(transcript!.sessionRequestMs).toBe(4000);
    });

    // burnRate consumption: input + cache write + output, cache reads excluded, each
    // response once at its final values even though usage repeats on every record.
    it('sums consumed tokens once per response, excluding cache reads', async () => {
      const usage = (output: number) => ({
        input_tokens: 5,
        cache_creation_input_tokens: 300,
        cache_read_input_tokens: 90000,
        output_tokens: output,
      });
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'one' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:01.000Z', message: { id: 'msg_a', usage: usage(0) } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:02.000Z', message: { id: 'msg_a', usage: usage(200) } },
        { type: 'user', timestamp: '2024-01-01T00:00:03.000Z', message: { content: 'two' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:04.000Z', message: { id: 'msg_b', usage: usage(100) } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      // (5 + 300 + 200) + (5 + 300 + 100)
      expect(transcript!.sessionConsumedTokens).toBe(910);
    });

    it('counts consumption once for a response split across incremental reads', async () => {
      const usage = (output: number) => ({ input_tokens: 5, cache_creation_input_tokens: 300, output_tokens: output });
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:01.000Z', message: { id: 'msg_a', usage: usage(0) } },
      ]);
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      await parseTranscript(TEST_FILE);

      await appendFile(
        TEST_FILE,
        '\n' + JSON.stringify({ type: 'assistant', timestamp: '2024-01-01T00:00:03.000Z', message: { id: 'msg_a', usage: usage(700) } }) + '\n'
      );
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionConsumedTokens).toBe(1005);
    });

    it('counts consumption for a response with no measurable span', async () => {
      await writeTranscript([
        { type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { input_tokens: 10, output_tokens: 90 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionConsumedTokens).toBe(100);
      expect(transcript!.sessionOutputTokens).toBe(0);
    });

    it('ignores non-finite token counts', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:02.000Z', message: { id: 'msg_a', usage: { input_tokens: 10, output_tokens: 400 } } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:03.000Z', message: { id: 'msg_a', usage: { input_tokens: -1, output_tokens: 1e400 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.lastRequestOutput).toBe(400);
      expect(transcript!.sessionConsumedTokens).toBe(410);
    });

    it('ignores sidechain records', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'user', isSidechain: true, timestamp: '2024-01-01T00:00:01.000Z', message: { content: 'sub task' } },
        { type: 'assistant', isSidechain: true, timestamp: '2024-01-01T00:00:02.000Z', message: { id: 'msg_sub', usage: { output_tokens: 999 } } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:04.000Z', message: { id: 'msg_a', usage: { output_tokens: 400 } } },
      ]);

      const { parseTranscript } = await import('../utils/transcript-parser.js');
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionOutputTokens).toBe(400);
      expect(transcript!.lastRequestDurationMs).toBe(4000);
    });

    // A response whose records straddle two incremental reads must be counted once,
    // at its final value.
    it('counts a response split across incremental reads once', async () => {
      await writeTranscript([
        { type: 'user', timestamp: '2024-01-01T00:00:00.000Z', message: { content: 'hi' } },
        { type: 'assistant', timestamp: '2024-01-01T00:00:02.000Z', message: { id: 'msg_a', usage: { output_tokens: 300 } } },
      ]);
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      await parseTranscript(TEST_FILE);

      await appendFile(
        TEST_FILE,
        JSON.stringify({ type: 'assistant', timestamp: '2024-01-01T00:00:05.000Z', message: { id: 'msg_a', usage: { output_tokens: 1000 } } }) + '\n'
      );
      const transcript = await parseTranscript(TEST_FILE);

      expect(transcript!.sessionOutputTokens).toBe(1000);
      expect(transcript!.sessionRequestMs).toBe(5000);
    });
  });
  describe('persisted parse state', () => {
    const entry = (id: string, out: number, t: string) =>
      JSON.stringify({ type: 'assistant', timestamp: t, message: { id, usage: { output_tokens: out } } });
    const user = (t: string) => JSON.stringify({ type: 'user', timestamp: t, message: { content: 'hi' } });

    /** Path of the persisted parse state (FILE_CACHE_DIR is under the mocked homedir). */
    async function stateFilePath(): Promise<string> {
      const dir = path.join(TEST_DIR, '.cache', 'agent-dashboard');
      const [file] = (await readdir(dir)).filter((f) => f.startsWith('transcript-'));
      return path.join(dir, file);
    }

    // Each status line render is a new process; a fresh module simulates that.
    async function freshParse() {
      vi.resetModules();
      const { parseTranscript } = await import('../utils/transcript-parser.js');
      return parseTranscript(TEST_FILE);
    }

    // Proves the second process resumed rather than re-parsing: the persisted total is
    // tampered with, and only a resumed parse carries the tampered value forward.
    it('resumes from persisted state in a new process', async () => {
      await writeFile(TEST_FILE, user('2024-01-01T00:00:00.000Z') + '\n' + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n');
      await freshParse();

      const statePath = await stateFilePath();
      const persisted = JSON.parse(await readFile(statePath, 'utf-8'));
      persisted.data.state.data.sessionOutputTokens = 10000;
      await writeFile(statePath, JSON.stringify(persisted));

      await appendFile(TEST_FILE, user('2024-01-01T00:00:10.000Z') + '\n' + entry('msg_b', 300, '2024-01-01T00:00:13.000Z') + '\n');
      const transcript = await freshParse();

      expect(transcript!.sessionOutputTokens).toBe(10300);
    });

    it('round-trips Maps and Sets', async () => {
      await writeFile(
        TEST_FILE,
        JSON.stringify({
          type: 'assistant',
          timestamp: '2024-01-01T00:00:00.000Z',
          message: { id: 'msg_a', content: [{ type: 'tool_use', id: 'tool_1', name: 'Read', input: { file_path: '/a/b.ts' } }] },
        }) + '\n'
      );
      await freshParse();
      await appendFile(TEST_FILE, user('2024-01-01T00:00:05.000Z') + '\n');
      const transcript = await freshParse();

      expect(transcript!.runningToolIds).toBeInstanceOf(Set);
      expect(transcript!.runningToolIds.has('tool_1')).toBe(true);
      expect(transcript!.toolUses).toBeInstanceOf(Map);
      expect(transcript!.toolUses.get('tool_1')?.name).toBe('Read');
    });

    // toolUses is saved with the state; a running Write/Agent must not drag its body or
    // prompt into every save, while the fields widgets read must survive the round-trip.
    it('persists only the tool input fields consumers read', async () => {
      const body = 'x'.repeat(50_000);
      await writeFile(
        TEST_FILE,
        JSON.stringify({
          type: 'assistant',
          timestamp: '2024-01-01T00:00:00.000Z',
          message: {
            id: 'msg_a',
            content: [
              { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/src/app.ts', content: body } },
              { type: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'scan', subagent_type: 'scout', model: 'haiku', prompt: body } },
            ],
          },
        }) + '\n'
      );
      await freshParse();

      expect((await readFile(await stateFilePath(), 'utf-8')).length).toBeLessThan(5_000);

      const { getRunningTools, extractAgentStatus } = await import('../utils/transcript-parser.js');
      const transcript = await freshParse();
      expect(getRunningTools(transcript!).find((t) => t.name === 'Write')?.target).toBe('app.ts');
      expect(extractAgentStatus(transcript!).active[0]).toMatchObject({ name: 'scout', description: 'scan', model: 'haiku' });
    });

    it('leaves a half-written trailing line for the next read', async () => {
      const full = entry('msg_a', 700, '2024-01-01T00:00:03.000Z');
      await writeFile(TEST_FILE, user('2024-01-01T00:00:00.000Z') + '\n' + full.slice(0, 40));
      expect((await freshParse())!.lastRequestOutput).toBe(0);

      await appendFile(TEST_FILE, full.slice(40) + '\n');
      expect((await freshParse())!.lastRequestOutput).toBe(700);
    });

    it('rebuilds when the path now holds a different file', async () => {
      await writeFile(TEST_FILE, user('2024-01-01T00:00:00.000Z') + '\n' + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n');
      await freshParse();

      // Same path, different (longer) content: resuming at the old offset would be wrong.
      await writeFile(TEST_FILE, user('2025-06-01T00:00:00.000Z') + '\n' + entry('msg_z', 900, '2025-06-01T00:00:04.000Z') + '\n' + user('2025-06-01T00:00:09.000Z') + '\n');
      const transcript = await freshParse();

      expect(transcript!.sessionOutputTokens).toBe(900);
      expect(transcript!.lastRequestId).toBe('msg_z');
    });

    it('invalidates persisted state after a same-size transcript replacement', async () => {
      const before = user('2024-01-01T00:00:00.000Z') + '\n' + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n';
      const after = user('2024-01-01T00:00:00.000Z') + '\n' + entry('msg_z', 900, '2024-01-01T00:00:02.000Z') + '\n';
      expect(Buffer.byteLength(after)).toBe(Buffer.byteLength(before));
      await writeFile(TEST_FILE, before);
      expect((await freshParse())!.sessionOutputTokens).toBe(100);
      await writeFile(TEST_FILE + '.new', after);
      await rename(TEST_FILE + '.new', TEST_FILE);
      const transcript = await freshParse();
      expect(transcript!.sessionOutputTokens).toBe(900);
      expect(transcript!.lastRequestId).toBe('msg_z');
    });

    it('invalidates the in-process state when equal-length bytes were edited', async () => {
      const prefix = user('2024-01-01T00:00:00.000Z') + '\n';
      await writeFile(TEST_FILE, prefix + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n');
      const {parseTranscript} = await import('../utils/transcript-parser.js');
      expect((await parseTranscript(TEST_FILE))!.sessionOutputTokens).toBe(100);
      await writeFile(TEST_FILE, prefix + entry('msg_z', 900, '2024-01-01T00:00:02.000Z') + '\n');
      await utimes(TEST_FILE, new Date(), new Date(Date.now() + 2000));
      expect((await parseTranscript(TEST_FILE))!.sessionOutputTokens).toBe(900);
    });

    it('does not resume from a replaced inode even if its head matches and it grew', async () => {
      const head = JSON.stringify({type:'user',timestamp:'2024-01-01T00:00:00.000Z',message:{content:'x'.repeat(2000)}}) + '\n';
      await writeFile(TEST_FILE, head + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n');
      expect((await freshParse())!.sessionOutputTokens).toBe(100);
      await writeFile(TEST_FILE + '.new', head + entry('msg_z', 900, '2024-01-01T00:00:02.000Z') + '\n' +
        user('2024-01-01T00:00:10.000Z') + '\n' + entry('msg_b', 300, '2024-01-01T00:00:13.000Z') + '\n');
      await rename(TEST_FILE + '.new', TEST_FILE);
      expect((await freshParse())!.sessionOutputTokens).toBe(1200);
    });

    it('rebuilds when the file was truncated', async () => {
      await writeFile(TEST_FILE, user('2024-01-01T00:00:00.000Z') + '\n' + entry('msg_a', 100, '2024-01-01T00:00:02.000Z') + '\n');
      await freshParse();

      await writeFile(TEST_FILE, user('2024-01-01T00:00:00.000Z') + '\n');
      expect((await freshParse())!.sessionOutputTokens).toBe(0);
    });
  });
});
