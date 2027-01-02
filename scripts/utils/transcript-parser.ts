/**
 * Transcript parser - parses Claude Code transcript.jsonl files
 * @handbook 4.5-transcript-incremental-parsing
 * @handbook 9.5-pane-views
 * @tested scripts/__tests__/transcript-parser.test.ts
 * @tested scripts/__tests__/transcript-views.test.ts
 * @tested scripts/__tests__/widgets.test.ts
 * Uses incremental parsing: remembers last byte offset and only parses new content.
 * The status line is a fresh process per render, so the parse state is also persisted
 * to the file cache; otherwise every render would re-parse the whole transcript.
 * Running tools, agents, tasks, and todos are tracked incrementally in processEntries()
 * so extract functions read O(1) instead of scanning the full transcript.
 */

import { open, readFile, stat, type FileHandle } from 'fs/promises';
import type { Stats } from 'fs';
import { basename } from 'path';
import type {
  TranscriptEntry,
  ParsedTranscript,
  TodoProgressData,
  WidgetContext,
  SlashCommandData,
  AgentStatusData,
  TurnRecord,
} from '../types.js';
import { truncate, terminalLabel } from './formatters.js';
import { fileCachePath, saveFileCache } from './file-cache.js';
import { hashToken } from './hash.js';
import { VERSION } from '../version.js';

/**
 * Incremental parse state for one transcript file.
 */
interface TranscriptState {
  path: string;
  /** Byte offset parsed so far — always just past a complete line */
  size: number;
  /**
   * Hash of the first min(size, HEAD_BYTES) bytes. Transcript files are append-only,
   * so a changed head means the path now holds a different file and the state must
   * be rebuilt. Hashed over the parsed range, not the current file, so growth alone
   * never looks like a replacement.
   */
  head: string;
  /** Identity from the existing stat call; same-size changes cannot be treated as unchanged. */
  identity: FileIdentity;
  data: ParsedTranscript;
}

/**
 * In-process tier: one slot, reused while one process renders the same transcript repeatedly
 * (tests, check-usage). Parsing another path (a pane view scanning subagents) replaces it; that
 * is only a speed loss, never a correctness one: every path also resumes from its persisted state.
 */
let cachedTranscript: TranscriptState | null = null;

interface FileIdentity { size: number; dev: number; ino: number; mtimeMs: number; ctimeMs: number; }

function fileIdentity(file: Stats): FileIdentity {
  const { size, dev, ino, mtimeMs, ctimeMs } = file;
  return { size, dev, ino, mtimeMs, ctimeMs };
}

/**
 * A subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`): every record there is
 * marked isSidechain, yet it is that file's main thread. Read from the path so a caller can
 * never parse one file both ways under the same persisted state. Either separator: POSIX `/`
 * and Windows `\\`, as path.join produces on each.
 */
const SUBAGENT_TRANSCRIPT_RE = /[\\/]subagents[\\/]agent-[^\\/]+\.jsonl$/;

/** Bytes hashed to fingerprint a transcript file (its first line carries the session id). */
const HEAD_BYTES = 1024;

/**
 * Create a fresh ParsedTranscript with all incremental tracking fields initialized.
 */
function createParsedTranscript(): ParsedTranscript {
  return {
    toolUses: new Map(),
    completedToolCount: 0,
    runningToolIds: new Set(),
    lastTodoWriteInput: null,
    lastTodoProgress: null,
    activeAgentIds: new Set(),
    completedAgentCount: 0,
    tasks: new Map(),
    nextTaskId: 1,
    pendingTaskCreates: new Map(),
    pendingTaskUpdates: new Map(),
    activeSlashCommand: null,
    sessionOutputTokens: 0,
    sessionRequestMs: 0,
    sessionConsumedTokens: 0,
    lastRequestOutput: 0,
    lastRequestInput: 0,
    turns: [],
    turnCount: 0,
    touchedFiles: new Map(),
    toolErrors: [],
    toolErrorCount: 0,
    backgroundTasks: new Map(),
  };
}

// Caps keep the persisted parse state small: it is rewritten on every render with new lines.
export const MAX_TURNS = 50;
const MAX_TOUCHED_FILES = 200;
export const MAX_TOOL_ERRORS = 30;
const MAX_BACKGROUND_TASKS = 30;
/** One-line text kept in the state: prompts, error lines, job descriptions and summaries. */
const LINE_MAX_CHARS = 120;

/** Tools whose successful result means a file was written; value is the path field. */
const FILE_WRITE_TOOLS: Record<string, string> = {
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

const COMMAND_ARGS_RE = /<command-args>([^<]*)<\/command-args>/;
const BASH_INPUT_RE = /^<bash-input>([\s\S]*?)<\/bash-input>/;
const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const BACKGROUND_ID_RE = /running in background with ID: ([\w-]+)/;
/** Tools that can return `running in background with ID: …` instead of their output. */
const BACKGROUND_TOOLS = new Set(['Bash', 'Monitor']);
const ASYNC_AGENT_ID_RE = /launched[\s\S]*?agentId: ([\w-]+)/i;

/** `Agent` in current Claude Code; `Task` is the pre-rename name still found in older transcripts. */
function isAgentTool(name: string): boolean {
  return name === 'Agent' || name === 'Task';
}

/** `Bash(npm test)`, or the bare name when the tool has no target. */
export function toolLabel(name: string, target?: string): string {
  const safeName = terminalLabel(name) || 'Tool';
  const safeTarget = terminalLabel(target);
  return safeTarget ? `${safeName}(${safeTarget})` : safeName;
}

function oneLine(text: string, max: number): string {
  return truncate(terminalLabel(text).replace(/\s+/g, ' ').trim(), max);
}

type ContentBlocks = NonNullable<NonNullable<TranscriptEntry['message']>['content']>;

/** Text of a user entry's prompt blocks; tool_result entries are not prompts. */
function promptText(content: ContentBlocks): string | null {
  if (typeof content === 'string') return content;
  if (content.some((b) => b.type === 'tool_result')) return null;
  return content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

/**
 * The prompt a user entry carries, or null when Claude Code wrote it: tool results,
 * task notifications, command stdout, caveats. A slash command shows as `/name args`,
 * shell input as `!cmd`. `isMeta` entries (skill bodies, image refs) are filtered by the caller.
 */
export function classifyPrompt(content: ContentBlocks): string | null {
  const raw = promptText(content);
  return raw === null ? null : classifyText(raw);
}

function classifyText(raw: string): string | null {
  const text = (raw.includes('<system-reminder>') ? raw.replace(SYSTEM_REMINDER_RE, '') : raw).trim();
  if (!text) return null;

  const cmd = text.match(SLASH_COMMAND_TAG_RE);
  if (cmd) {
    const name = cmd[1].trim();
    if (!name.startsWith('/')) return null;
    const args = text.match(COMMAND_ARGS_RE)?.[1] ?? '';
    return oneLine(`${name} ${args}`, LINE_MAX_CHARS);
  }
  const bash = text.match(BASH_INPUT_RE);
  if (bash) return oneLine(`!${bash[1]}`, LINE_MAX_CHARS);
  if (text.startsWith('<')) return null;
  return oneLine(text, LINE_MAX_CHARS);
}

/** A tool_result's text, whether sent as a string or as text blocks. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    .join('\n');
}

function errorMessage(text: string): string {
  const cleaned = text.replace(/<\/?tool_use_error>/g, '').trim();
  return oneLine(cleaned.split('\n')[0] ?? '', LINE_MAX_CHARS);
}

/** Map insertion order is age order: drop the oldest keys past `max`. */
function capMap<V>(map: Map<string, V>, max: number): void {
  for (const key of map.keys()) {
    if (map.size <= max) break;
    map.delete(key);
  }
}

function pushCapped<T>(list: T[], item: T, max: number): void {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}

function xmlTag(text: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start < 0) return undefined;
  const end = text.indexOf(`</${tag}>`, start);
  return end < 0 ? undefined : text.slice(start + open.length, end).trim();
}

/** Apply a `<task-notification>` (background job or async agent came to rest). */
function applyTaskNotification(existing: ParsedTranscript, text: string, at: number): void {
  const id = xmlTag(text, 'task-id');
  if (!id) return;
  const task = existing.backgroundTasks.get(id);
  if (!task) return;
  task.status = xmlTag(text, 'status') ?? 'completed';
  const summary = xmlTag(text, 'summary');
  if (summary) task.summary = oneLine(summary, LINE_MAX_CHARS);
  task.endedAt = at;
}

/**
 * Matches `<command-name>/xxx</command-name>` tags injected by Claude Code
 * when a user types a slash command. Captures the full name including the
 * leading slash (e.g. '/superpowers:brainstorming').
 */
const SLASH_COMMAND_TAG_RE = /<command-name>([^<]+)<\/command-name>/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parse one JSONL record at a time, skipping malformed lines. Large cold
 * reads should not hold every decoded message and a split-line array in
 * memory while updating the bounded transcript summary.
 */
function* parseJsonlContent(content: string): Generator<TranscriptEntry> {
  let start = 0;
  while (start < content.length) {
    const newline = content.indexOf('\n', start);
    const end = newline < 0 ? content.length : newline;
    const line = content.slice(start, end);
    start = end + 1;
    if (!line) continue;
    try {
      const raw: unknown = JSON.parse(line);
      if (!isRecord(raw)) continue;
      const entry = raw as unknown as TranscriptEntry;
      // JSON validity alone does not guarantee a transcript record shape.
      // Validate before mutating incremental state to avoid an exception
      // midway through a batch and repeated accounting on the next render.
      if (entry.type === 'user' || entry.type === 'assistant') {
        if (entry.message != null && !isRecord(entry.message)) continue;
        const content = entry.message?.content;
        if (Array.isArray(content)) {
          // Preserve valid tool/result/text siblings rather than losing a
          // complete message because one block is malformed.
          if (content.some((block) => !isRecord(block))) {
            entry.message!.content = content.filter(isRecord);
          }
        } else if (content !== undefined && typeof content !== 'string') {
          continue;
        }
      }
      yield entry;
    } catch {
      // Skip malformed lines
    }
  }
}

/** ISO timestamps and numeric Unix milliseconds; never coerce structured JSON. */
function timestampMs(value: unknown): number {
  if (typeof value === 'string') return Date.parse(value);
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15
    ? Math.trunc(value) : NaN;
}

/**
 * Process entries and merge into existing parsed transcript data.
 * Incrementally updates running tools, agents, tasks, and last TodoWrite.
 */
function processEntries(
  entries: Iterable<TranscriptEntry>,
  existing: ParsedTranscript,
  sidechain = false
): void {
  for (const entry of entries) {
    // A subagent's own transcript marks every record isSidechain; there it is the main thread.
    const isMain = sidechain || !entry.isSidechain;
    const at = timestampMs(entry.timestamp);
    if (isMain) trackThread(existing, entry, at);

    // Track session start time from first entry
    if (existing.sessionStartTime === undefined && Number.isFinite(at)) {
      existing.sessionStartTime = at;
    }

    // Extract session name from /rename command
    if (typeof entry.customTitle === 'string' && entry.customTitle) {
      existing.sessionName = entry.customTitle;
    }

    // Extract tool_use blocks
    if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block.type === 'tool_use' && typeof block.id === 'string' && block.id &&
            typeof block.name === 'string' && block.name) {
          existing.toolUses.set(block.id, {
            name: block.name,
            timestamp: Number.isFinite(at) ? entry.timestamp : undefined,
            target: extractToolTarget(block.name, block.input),
            input: retainToolInput(block.name, block.input),
          });
          existing.runningToolIds.add(block.id);

          const turn = isMain ? existing.turns.at(-1) : undefined;
          if (turn) {
            turn.tools++;
            if (isAgentTool(block.name)) turn.agents++;
          }

          // Track subagent dispatches.
          if (isAgentTool(block.name)) {
            existing.activeAgentIds.add(block.id);
          }

          // Track pending TaskCreate/TaskUpdate for deferred application on result
          if (block.name === 'TaskCreate') {
            const input = block.input as { subject?: string; status?: string } | undefined;
            if (typeof input?.subject === 'string' && input.subject &&
                (input.status == null || typeof input.status === 'string')) {
              existing.pendingTaskCreates.set(block.id, {
                subject: input.subject,
                status: normalizeTaskStatus(input.status || 'pending'),
              });
            }
          } else if (block.name === 'TaskUpdate') {
            const input = block.input as { taskId?: string; status?: string; subject?: string } | undefined;
            if (typeof input?.taskId === 'string' && input.taskId) {
              existing.pendingTaskUpdates.set(block.id, {
                taskId: input.taskId,
                status: typeof input.status === 'string' ? input.status : undefined,
                subject: typeof input.subject === 'string' ? input.subject : undefined,
              });
            }
          }
        }
      }
    }

    // User entries are visited in two separate blocks (text vs tool_result) instead
    // of one merged loop: text drives slash-command tracking, tool_result drives
    // tool/task lifecycle. Splitting keeps each concern flat and avoids interleaving
    // two state machines.
    //
    // String-form content needs care: Claude Code injects system entries like
    // `<local-command-stdout>` and `<local-command-caveat>` right after a
    // `<command-name>` slash command. Treating those as plain user text would
    // clear the command within milliseconds of setting it. We classify a string
    // payload as (a) command-name capture, (b) genuine plain text, or (c) system
    // lifecycle tag (no state change).
    if (entry.type === 'user' && entry.message?.content !== undefined) {
      const content = entry.message.content;
      let matchedName: string | null = null;
      let hasText = false;

      if (typeof content === 'string') {
        const m = content.match(SLASH_COMMAND_TAG_RE);
        if (m) {
          const name = m[1].trim();
          if (name.startsWith('/')) {
            matchedName = name;
            hasText = true;
          }
        } else {
          const trimmed = content.trim();
          if (trimmed.length > 0 && !trimmed.startsWith('<')) {
            hasText = true;
          }
        }
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type !== 'text' || typeof block.text !== 'string') continue;
          hasText = true;
          const m = block.text.match(SLASH_COMMAND_TAG_RE);
          if (m) {
            const name = m[1].trim();
            if (name.startsWith('/')) matchedName = name;
            break;
          }
        }
      }

      if (hasText) {
        existing.activeSlashCommand = matchedName
          ? {
              name: matchedName,
              startTime: Number.isFinite(at) ? at : Date.now(),
            }
          : null;
      }
    }

    // Extract tool_result blocks (they come as user messages with tool_result content)
    if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string' && block.tool_use_id) {
          existing.completedToolCount++;
          existing.runningToolIds.delete(block.tool_use_id);

          // Track agent (Task) completions
          if (existing.activeAgentIds.delete(block.tool_use_id)) {
            existing.completedAgentCount++;
          }

          // Track last completed TodoWrite
          const tool = existing.toolUses.get(block.tool_use_id);
          if (tool?.name === 'TodoWrite' && !block.is_error) {
            existing.lastTodoWriteInput = tool.input;
            existing.lastTodoProgress = summarizeTodoInput(tool.input);
          }

          if (isMain) trackToolResult(existing, block, tool, Number.isFinite(at) ? at : Date.now());

          // Successful results alone establish task state. Failed creation
          // attempts must not consume an inferred sequential task ID.
          const pendingCreate = existing.pendingTaskCreates.get(block.tool_use_id);
          if (pendingCreate) {
            if (!block.is_error) {
              const seqId = String(existing.nextTaskId++);
              existing.tasks.set(seqId, {
                subject: pendingCreate.subject,
                status: pendingCreate.status,
              });
            }
            existing.pendingTaskCreates.delete(block.tool_use_id);
          }

          // A failed update also clears its pending record, but does not
          // replace the last observed successful task label or status.
          const pendingUpdate = existing.pendingTaskUpdates.get(block.tool_use_id);
          if (pendingUpdate) {
            if (!block.is_error) {
              const task = existing.tasks.get(pendingUpdate.taskId);
              if (task) {
                if (pendingUpdate.status) task.status = normalizeTaskStatus(pendingUpdate.status);
                if (pendingUpdate.subject) task.subject = pendingUpdate.subject;
              }
            }
            existing.pendingTaskUpdates.delete(block.tool_use_id);
          }

          // Prune completed tool from Map (no longer needed for display)
          existing.toolUses.delete(block.tool_use_id);
        }
      }
    }

    accountTokens(existing, entry, isMain, at);
  }
}

/**
 * Per-thread state for the pane views: turn boundaries, last activity, and whether the
 * thread came to rest. Main-thread entries only (see processEntries' `isMain`).
 */
function trackThread(existing: ParsedTranscript, entry: TranscriptEntry, at: number): void {
  if (Number.isFinite(at)) existing.lastEntryAt = Math.max(existing.lastEntryAt ?? at, at);

  if (entry.type === 'assistant') {
    const model = entry.message?.model;
    if (typeof model === 'string' && model && !model.startsWith('<')) existing.lastModel = model;
    const stopReason = entry.message?.stop_reason;
    existing.lastStopReason = typeof stopReason === 'string' ? stopReason : undefined;
    const turn = existing.turns.at(-1);
    if (turn && Number.isFinite(at)) turn.lastAt = Math.max(turn.lastAt, at);
    return;
  }

  if (entry.type !== 'user' || entry.message?.content === undefined) return;

  const text = promptText(entry.message.content);
  const isNotification = text?.trimStart().startsWith('<task-notification>') ?? false;
  if (isNotification) applyTaskNotification(existing, text!, Number.isFinite(at) ? at : Date.now());
  const prompt = text === null || isNotification || entry.isMeta ? null : classifyText(text);

  // A tool result (no prompt text), a notification, or a prompt sends the thread back to
  // work. Local command output (`/exit`, `!cmd` stdout) does not: it keeps a rest state.
  if (text === null || isNotification || prompt !== null) existing.lastStopReason = undefined;
  if (prompt === null || !Number.isFinite(at)) return;
  const turn: TurnRecord = { at, prompt, lastAt: at, tokensIn: 0, tokensOut: 0, tools: 0, agents: 0 };
  pushCapped(existing.turns, turn, MAX_TURNS);
  existing.turnCount++;
}

type ContentBlock = Extract<ContentBlocks, unknown[]>[number];

/** Files written, failures, and background jobs started — read from one tool_result. */
function trackToolResult(
  existing: ParsedTranscript,
  block: ContentBlock,
  tool: ReturnType<ParsedTranscript['toolUses']['get']>,
  at: number
): void {
  // The result text is read only where it matters: most results are Read/Grep output.
  if (block.is_error) {
    existing.toolErrorCount++;
    pushCapped(
      existing.toolErrors,
      { at, tool: tool?.name ?? 'Tool', target: tool?.target, message: errorMessage(toolResultText(block.content)) },
      MAX_TOOL_ERRORS
    );
    return;
  }
  if (!tool) return;

  const pathField = FILE_WRITE_TOOLS[tool.name];
  const filePath = pathField ? (tool.input as Record<string, unknown> | undefined)?.[pathField] : undefined;
  if (typeof filePath === 'string') {
    const prev = existing.touchedFiles.get(filePath);
    existing.touchedFiles.set(filePath, { edits: (prev?.edits ?? 0) + 1, lastAt: at });
    capMap(existing.touchedFiles, MAX_TOUCHED_FILES);
  }

  const isAgent = isAgentTool(tool.name);
  if (!isAgent && !BACKGROUND_TOOLS.has(tool.name)) return;
  const text = toolResultText(block.content);
  const id = text.match(isAgent ? ASYNC_AGENT_ID_RE : BACKGROUND_ID_RE)?.[1];
  if (id) {
    const description = (tool.input as { description?: unknown } | undefined)?.description;
    existing.backgroundTasks.set(id, {
      kind: isAgent ? 'agent' : tool.name === 'Bash' ? 'bash' : 'other',
      description: typeof description === 'string' ? oneLine(description, LINE_MAX_CHARS) : tool.target,
      startedAt: at,
      status: 'running',
    });
    capMap(existing.backgroundTasks, MAX_BACKGROUND_TASKS);
  }
}

/** A request counts toward session totals only once it has both output and a span. */
function isMeasured(outputTokens: number, durationMs?: number): boolean {
  return outputTokens > 0 && durationMs !== undefined && durationMs > 0;
}

/** Positive finite token count, or 0 for missing, invalid, or zero values. */
function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Token accounting for the tokenSpeed / tokenSpeedLast / burnRate widgets.
 *
 * Both halves of each rate come from the main transcript. stdin's
 * cost.total_api_duration_ms is not usable as a denominator: it accumulates every
 * API call in the process (subagents, compaction, side queries), while subagent
 * output lives in separate transcripts.
 *
 * A response arrives as several records sharing one message id; the usage block
 * repeats on each, mostly 0 with the real count on the last, so the newest value
 * per id wins. A request's span runs from the `user` entry (prompt or tool_result)
 * that triggered it to its latest record — the response's own first-to-last record
 * gap covers only the tail of the stream and would overstate the rate.
 *
 * burnRate's consumption counts input + cache write + output per request. Cache reads
 * are excluded: they are billed at a fraction of input and re-read the whole prefix on
 * every call, so including them made the figure track context size, not spend.
 */
function accountTokens(existing: ParsedTranscript, entry: TranscriptEntry, isMain: boolean, t: number): void {
  // Subagent records interleave with the main thread and would both move the
  // boundary and switch the tracked request id.
  if (!isMain) return;
  if (entry.type !== 'user' && entry.type !== 'assistant') return;


  if (entry.type === 'user') {
    // Only user entries start a request. system/attachment/progress entries can land
    // between the trigger and the response and would shorten the span.
    existing.lastBoundaryAt = Number.isFinite(t) ? t : undefined;
    return;
  }

  const msg = entry.message as
    | {
        id?: string;
        usage?: { input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number };
      }
    | undefined;
  const msgId = msg?.id;
  if (typeof msgId !== 'string' || !msgId) return;

  // O(1) state: main-thread records of one response are contiguous, so tracking the
  // newest id is enough to dedupe. This state survives incremental reads, so a
  // response split across two reads is still counted once.
  if (msgId !== existing.lastRequestId) {
    existing.lastRequestId = msgId;
    existing.lastRequestOutput = 0;
    existing.lastRequestInput = 0;
    existing.lastRequestDurationMs = undefined;
    // Pin the start now: with streaming tool execution a tool_result can be written
    // before this response's later records, and must not restart its span.
    existing.lastRequestStartAt = existing.lastBoundaryAt;
  }

  const prevOut = existing.lastRequestOutput;
  const prevIn = existing.lastRequestInput;
  const prevMs = existing.lastRequestDurationMs;

  // The usage block repeats on every record of a response; the newest max wins.
  const usage = msg?.usage;
  existing.lastRequestOutput = Math.max(prevOut, tokenCount(usage?.output_tokens));
  existing.lastRequestInput = Math.max(
    prevIn,
    tokenCount(usage?.input_tokens) + tokenCount(usage?.cache_creation_input_tokens)
  );
  existing.sessionConsumedTokens +=
    existing.lastRequestInput - prevIn + existing.lastRequestOutput - prevOut;
  const turn = existing.turns.at(-1);
  if (turn) {
    turn.tokensIn += existing.lastRequestInput - prevIn;
    turn.tokensOut += existing.lastRequestOutput - prevOut;
  }

  const start = existing.lastRequestStartAt;
  if (Number.isFinite(t) && start !== undefined && t > start) {
    // Delayed records for the same response may carry an earlier timestamp.
    existing.lastRequestDurationMs = Math.max(prevMs ?? 0, t - start);
  }

  // Session totals hold only requests with both a count and a span, so the two
  // halves of the ratio always cover the same requests. Apply this request's delta.
  if (isMeasured(prevOut, prevMs)) {
    existing.sessionOutputTokens -= prevOut;
    existing.sessionRequestMs -= prevMs!;
  }
  if (isMeasured(existing.lastRequestOutput, existing.lastRequestDurationMs)) {
    existing.sessionOutputTokens += existing.lastRequestOutput;
    existing.sessionRequestMs += existing.lastRequestDurationMs!;
  }
}

/**
 * Persisted-state compatibility key. Any change to the plugin version or to
 * ParsedTranscript's initialized fields discards older state instead of resuming
 * from a shape the current code does not expect.
 */
const STATE_SIGNATURE = `${VERSION}:file-identity-v9:${Object.keys(createParsedTranscript()).sort().join(',')}`;

function stateCachePath(transcriptPath: string): string {
  return fileCachePath(`transcript-${hashToken(transcriptPath)}.json`);
}

// ParsedTranscript holds Maps and Sets, which JSON drops; tag them so they round-trip.
function stateReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) return { __map: [...value] };
  if (value instanceof Set) return { __set: [...value] };
  return value;
}

function stateReviver(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object') {
    const tagged = value as { __map?: unknown; __set?: unknown };
    if (Array.isArray(tagged.__map)) return new Map(tagged.__map as [unknown, unknown][]);
    if (Array.isArray(tagged.__set)) return new Set(tagged.__set);
  }
  return value;
}

async function loadPersistedState(transcriptPath: string): Promise<TranscriptState | null> {
  try {
    const raw = await readFile(stateCachePath(transcriptPath), 'utf-8');
    const entry = JSON.parse(raw, stateReviver) as {
      data?: { signature?: string; state?: TranscriptState };
    };
    const persisted = entry.data;
    if (persisted?.signature !== STATE_SIGNATURE || !persisted.state) return null;
    // Guards the (practically impossible) hash collision between two transcript paths.
    if (persisted.state.path !== transcriptPath) return null;
    return persisted.state;
  } catch {
    return null;
  }
}

/**
 * Written only when new lines were parsed, so the 1-hour cleanup sweep removes the
 * state of a transcript idle for over an hour; the next render then re-parses once.
 * Accepted: correct either way, and cheaper than touching the file on every render.
 */
async function persistState(state: TranscriptState): Promise<void> {
  // saveFileCache stringifies without a replacer, so pre-serialize the Maps and Sets.
  const payload = JSON.parse(JSON.stringify({ signature: STATE_SIGNATURE, state }, stateReplacer));
  await saveFileCache(stateCachePath(state.path), payload);
}

/** Read the exact observed byte budget, including successful short reads. */
async function readBytes(fd: FileHandle, offset: number, end: number): Promise<Buffer> {
  const length = end - offset;
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  let consumed = 0;
  while (consumed < length) {
    const { bytesRead } = await fd.read(buffer, consumed, length - consumed, offset + consumed);
    if (bytesRead === 0) throw new Error('Transcript changed during read');
    consumed += bytesRead;
  }
  return buffer;
}

/**
 * Read complete lines from `offset` to `fileSize`. A half-written trailing line is
 * left for the next read instead of being consumed and lost; a trailing line that
 * already parses as JSON is complete and is consumed (a cut-off object never parses).
 */
async function readCompleteLines(
  fd: FileHandle,
  offset: number,
  fileSize: number
): Promise<{ content: string; nextOffset: number; head?: string }> {
  const buffer = await readBytes(fd, offset, fileSize);
  const end = buffer.lastIndexOf(0x0a) + 1;
  const tail = buffer.subarray(end).toString('utf-8');
  const consumed = tail.trim() && isCompleteJson(tail) ? buffer.length : end;
  // A cold read already contains the head; avoid rereading the same bytes
  // and hash only the portion that actually advances the parsed offset.
  const head = offset === 0 && consumed > 0
    ? hashToken(buffer.subarray(0, Math.min(consumed, HEAD_BYTES)).toString('utf-8')) : undefined;
  return { content: buffer.subarray(0, consumed).toString('utf-8'), nextOffset: offset + consumed, head };
}

function isCompleteJson(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

async function readHead(fd: FileHandle, parsedSize: number): Promise<string> {
  return hashToken((await readBytes(fd, 0, Math.min(parsedSize, HEAD_BYTES))).toString('utf-8'));
}

/** The observed prefix may grow by appends, but must remain the same file. */
function matchesObserved(observed: FileIdentity, current: FileIdentity): boolean {
  return observed.dev === current.dev && observed.ino === current.ino &&
    current.size >= observed.size && (current.size > observed.size ||
      (current.mtimeMs === observed.mtimeMs && current.ctimeMs === observed.ctimeMs));
}

/** Check the previous marker before opening; growth also needs a head check. */
function canResume(state: TranscriptState, file: FileIdentity): boolean {
  const previous = state.identity;
  return !!previous && state.size <= file.size && matchesObserved(previous, file);
}

function freshTranscriptState(path: string, identity: FileIdentity): TranscriptState {
  return { path, size: 0, head: hashToken(''), identity, data: createParsedTranscript() };
}

/**
 * Parse transcript JSONL file
 * Uses incremental parsing: only reads new bytes since last parse. State comes from
 * this process first, then from the persisted file cache, else a full parse.
 */
export async function parseTranscript(transcriptPath: string): Promise<ParsedTranscript | null> {
  try {
    const identity = fileIdentity(await stat(transcriptPath));
    const fileSize = identity.size;

    let state: TranscriptState | null =
      cachedTranscript?.path === transcriptPath ? cachedTranscript : await loadPersistedState(transcriptPath);
    // Truncated, replaced or equal-size modified file: rebuild from scratch.
    if (state && !canResume(state, identity)) state = null;
    state ??= freshTranscriptState(transcriptPath, identity);

    if (state.size < fileSize) {
      // The fingerprint and suffix must come from the same descriptor.
      // Validate the descriptor and current path before mutating cached state;
      // an inconsistent read is retried on a later render, never published.
      // Ordinary same-file appends beyond fileSize remain for the next read.
      const fd = await open(transcriptPath, 'r');
      let batch: { content: string; nextOffset: number; head?: string };
      let head: string;
      try {
        const opened = fileIdentity(await fd.stat());
        if (!matchesObserved(identity, opened)) return null;
        if (state.size > 0 && state.identity.size !== fileSize &&
            state.head !== await readHead(fd, state.size)) state = freshTranscriptState(transcriptPath, identity);
        batch = await readCompleteLines(fd, state.size, fileSize);
        head = batch.nextOffset > state.size && state.size < HEAD_BYTES
          ? batch.head ?? await readHead(fd, batch.nextOffset) : state.head;
        const completed = fileIdentity(await fd.stat());
        if (!matchesObserved(opened, completed) ||
            !matchesObserved(completed, fileIdentity(await stat(transcriptPath)))) return null;
      } finally {
        await fd.close();
      }
      if (batch.nextOffset > state.size) {
        processEntries(parseJsonlContent(batch.content), state.data, SUBAGENT_TRANSCRIPT_RE.test(transcriptPath));
        state.head = head;
        state.size = batch.nextOffset;
        state.identity = identity;
        await persistState(state);
      }
    }

    state.identity = identity;
    cachedTranscript = state;
    return state.data;
  } catch {
    return null;
  }
}

/**
 * The part of a tool's input that consumers read after the tool_use record: Agent/Task
 * metadata for agentStatus, the todo list for todoProgress. Everything else is dropped,
 * because toolUses is persisted with the parse state and a running (or never-answered)
 * Write/Edit/Agent call would otherwise carry its whole body or prompt into every save.
 */
function retainToolInput(name: string, input: unknown): unknown {
  if (!input || typeof input !== 'object') return undefined;
  const inp = input as Record<string, unknown>;
  switch (name) {
    case 'Agent':
    case 'Task':
      return {
        description: typeof inp.description === 'string' ? inp.description : undefined,
        subagent_type: typeof inp.subagent_type === 'string' ? inp.subagent_type : undefined,
        model: typeof inp.model === 'string' ? inp.model : undefined,
      };
    case 'TodoWrite':
      return { todos: Array.isArray(inp.todos) ? normalizedTodoList(inp.todos) : undefined };
    case 'Bash':
    case 'Monitor':
      return typeof inp.description === 'string' ? { description: inp.description } : undefined;
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return { file_path: typeof inp.file_path === 'string' ? inp.file_path : undefined };
    case 'NotebookEdit':
      return { notebook_path: typeof inp.notebook_path === 'string' ? inp.notebook_path : undefined };
    default:
      return undefined;
  }
}

/**
 * Extract a human-readable target from a tool's input.
 * Returns the file basename for file tools, pattern for search tools,
 * or truncated command for Bash.
 */
export function extractToolTarget(name: string, input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const inp = input as Record<string, unknown>;
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return typeof inp.file_path === 'string' ? terminalLabel(basename(inp.file_path)) || undefined : undefined;
    case 'NotebookEdit':
      return typeof inp.notebook_path === 'string' ? terminalLabel(basename(inp.notebook_path)) || undefined : undefined;
    case 'Glob':
    case 'Grep':
      return typeof inp.pattern === 'string' ? truncate(terminalLabel(inp.pattern), 20) || undefined : undefined;
    case 'Bash':
      return typeof inp.command === 'string' ? truncate(terminalLabel(inp.command), 25) || undefined : undefined;
    default:
      return undefined;
  }
}

/**
 * Get running tools from incrementally tracked runningToolIds.
 * O(k) where k = number of currently running tools (typically 0-3).
 */
export function getRunningTools(
  transcript: ParsedTranscript
): Array<{ name: string; startTime: number; target?: string }> {
  const running: Array<{ name: string; startTime: number; target?: string }> = [];

  for (const id of transcript.runningToolIds) {
    const tool = transcript.toolUses.get(id);
    if (!tool) continue;
    const at = timestampMs(tool.timestamp);
    running.push({
      name: tool.name,
      startTime: Number.isFinite(at) ? at : Date.now(),
      target: tool.target,
    });
  }

  return running;
}

/**
 * Get completed tool count
 */
export function getCompletedToolCount(transcript: ParsedTranscript): number {
  return transcript.completedToolCount;
}

/**
 * Normalize task/todo status variants to canonical values.
 * Maps upstream API variants (not_started, running, done, complete)
 * to the canonical set used in TodoProgressData.
 */
export function normalizeTaskStatus(status: string): string {
  switch (status) {
    case 'not_started':
      return 'pending';
    case 'running':
      return 'in_progress';
    case 'complete':
    case 'done':
      return 'completed';
    default:
      return status;
  }
}

/** Only string labels and statuses are accepted from untrusted transcript JSON. */
function validTodoRow(value: unknown): value is { content: string; status?: string | null } {
  return isRecord(value) && typeof value.content === 'string' &&
    (value.status == null || typeof value.status === 'string');
}

function normalizedTodoList(todos: unknown[]): TodoItem[] {
  const result: TodoItem[] = [];
  for (const todo of todos) {
    if (!validTodoRow(todo)) continue;
    result.push({ content: todo.content, status: normalizeTaskStatus(todo.status ?? 'pending') });
  }
  return result;
}

/**
 * Extract TodoWrite progress from the last successful update.
 * One traversal, no temporary list; use the same validated rows and
 * missing-status rule as the full todos pane.
 */
function summarizeTodoInput(input: unknown): TodoProgressData | null {
  if (!isRecord(input) || !Array.isArray(input.todos)) return null;
  let completed = 0, total = 0;
  let current: TodoProgressData['current'];
  for (const todo of input.todos) {
    if (!validTodoRow(todo)) continue;
    total++;
    const status = normalizeTaskStatus(todo.status ?? 'pending');
    if (status === 'completed') completed++;
    else if (!current && (status === 'in_progress' || status === 'pending')) {
      current = { content: todo.content, status };
    }
  }
  return { current, completed, total };
}

export function extractTodoProgress(transcript: ParsedTranscript): TodoProgressData | null {
  // The statusline is commonly a fresh process. Persist this summary with
  // the validated TodoWrite input and compute it only on a successful
  // update. Older/external in-memory fixtures without the derived value
  // still use the same defensive traversal.
  const summary = transcript.lastTodoProgress;
  if (summary === undefined) return summarizeTodoInput(transcript.lastTodoWriteInput);
  if (summary === null) return null;
  return { ...summary, current: summary.current ? { ...summary.current } : undefined };
}

/** Extract task progress directly from the validated task map. */
export function extractTaskProgress(transcript: ParsedTranscript): TodoProgressData | null {
  if (transcript.tasks.size === 0) return null;
  let completed = 0;
  let current: TodoProgressData['current'];
  for (const task of transcript.tasks.values()) {
    if (task.status === 'completed') completed++;
    else if (!current && (task.status === 'in_progress' || task.status === 'pending')) {
      current = { content: task.subject, status: task.status };
    }
  }
  return { current, completed, total: transcript.tasks.size };
}

/**
 * Unified progress extractor: Tasks API (TaskCreate/TaskUpdate) first,
 * falls back to TodoWrite for backward compatibility.
 */
export function extractTodoOrTaskProgress(
  transcript: ParsedTranscript
): TodoProgressData | null {
  return extractTaskProgress(transcript) ?? extractTodoProgress(transcript);
}

/**
 * Convenience helper: get parsed transcript from widget context.
 * Eliminates the repeated null-check boilerplate in widget getData methods.
 */
export async function getTranscript(ctx: WidgetContext): Promise<ParsedTranscript | null> {
  const transcriptPath = ctx.stdin.transcript_path;
  if (!transcriptPath) return null;
  return parseTranscript(transcriptPath);
}

/**
 * Extract agent status from incrementally tracked fields.
 * O(a) where a = number of active agents (typically 0-5).
 */
export function extractAgentStatus(
  transcript: ParsedTranscript
): AgentStatusData {
  const active: AgentStatusData['active'] = [];
  if (transcript.activeAgentIds.size === 0) return { active, completed: transcript.completedAgentCount };
  // These are display-only labels. Read both process environment values once per
  // synchronous extraction instead of querying them for every recorded agent.
  const displayEnv = transcript.activeAgentIds.size === 1 ? process.env : {
    CLAUDE_CODE_SUBAGENT_MODEL: process.env.CLAUDE_CODE_SUBAGENT_MODEL,
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE,
  };

  for (const id of transcript.activeAgentIds) {
    const tool = transcript.toolUses.get(id);
    if (!tool) continue;
    const input = tool.input as {
      description?: unknown;
      subagent_type?: unknown;
      /** Per-invocation model label recorded in the transcript */
      model?: unknown;
    } | undefined;
    const subagentType = typeof input?.subagent_type === 'string' ? input.subagent_type : undefined;
    active.push({
      name: subagentType || 'Agent',
      description: typeof input?.description === 'string' ? input.description : undefined,
      model: resolveSubagentModel(subagentType, typeof input?.model === 'string' ? input.model : undefined, displayEnv),
    });
  }

  return { active, completed: transcript.completedAgentCount };
}

/** Built-in subagent types whose model follows the standard resolution order. */
const ENV_DEFAULT_SUBAGENT_TYPES = new Set(['general-purpose', 'claude']);

/**
 * Best-effort resolution of the model a subagent runs on, following Claude Code's
 * order (per-invocation `model` → definition frontmatter → CLAUDE_CODE_SUBAGENT_MODEL
 * → main model). Frontmatter isn't visible from the transcript, so the env default
 * is only applied to built-in types known to have no frontmatter override
 * (general-purpose, claude). Returns undefined when the subagent inherits the
 * main conversation's model or the answer can't be known — never a guess.
 *
 * - `fork` always inherits the parent model (even under FORCE).
 * - `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` pins every non-fork subagent to
 *   CLAUDE_CODE_SUBAGENT_MODEL; Explore keeps its own cap so it is excluded.
 */
export function resolveSubagentModel(
  subagentType: string | undefined,
  explicitModel: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (subagentType === 'fork') return undefined;

  const envModel = env.CLAUDE_CODE_SUBAGENT_MODEL?.trim() || undefined;
  const force = env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE;
  const forced = force === '1' || force === 'true';

  if (forced && envModel && subagentType !== 'Explore') return envModel;
  if (explicitModel?.trim()) return explicitModel.trim();
  if (envModel && subagentType && ENV_DEFAULT_SUBAGENT_TYPES.has(subagentType)) {
    return envModel;
  }
  return undefined;
}

/**
 * Return the slash command active for the current turn, or null if the
 * user's last input was plain text. O(1) — value tracked in processEntries.
 */
export function getActiveSlashCommand(
  transcript: ParsedTranscript
): SlashCommandData | null {
  return transcript.activeSlashCommand;
}

interface TodoItem {
  content: string;
  status: string;
}

/**
 * The whole todo list for the pane's todos view, in list order. Same precedence as
 * extractTodoOrTaskProgress: Tasks API first, TodoWrite as the fallback.
 */
export function extractTodoList(transcript: ParsedTranscript): TodoItem[] {
  if (transcript.tasks.size > 0) {
    const items: TodoItem[] = [];
    for (const task of transcript.tasks.values()) items.push({ content: task.subject, status: task.status });
    return items;
  }
  const input = transcript.lastTodoWriteInput;
  if (!isRecord(input) || !Array.isArray(input.todos)) return [];
  return normalizedTodoList(input.todos);
}
