/**
 * Files view: what Edit/Write changed this session, across the main thread and subagents.
 * @handbook 9.5-pane-views
 * @tested scripts/__tests__/pane-views.test.ts
 */

import type { TouchedFile } from '../types.js';
import { colorize } from '../utils/colors.js';
import { ICON } from '../utils/emoji.js';
import { terminalLabel } from '../utils/formatters.js';
import type { SubagentInfo } from '../utils/subagents.js';
import { displayPath, emptyView, header, type ViewContext } from './shared.js';

const MAX_FILE_LINES = 30;

interface FileRow {
  path: string;
  mainEdits: number;
  agentEdits: number;
  /** Distinct subagents that wrote the file (agentEdits counts their edits) */
  agentCount: number;
  lastAt: number;
}

const compareRows = (a: FileRow, b: FileRow): number =>
  b.mainEdits + b.agentEdits - (a.mainEdits + a.agentEdits) || b.lastAt - a.lastAt;

function visibleRows<T>(rows: Iterable<T>, total: number, compare: (a: T, b: T) => number): T[] {
  if (total <= 128) return [...rows].sort(compare).slice(0, MAX_FILE_LINES);
  // Keep just the visible ranked prefix. Insert after existing equal-ranked
  // rows to retain the stable insertion order of the former full sort.
  const top: T[] = [];
  for (const row of rows) {
    if (top.length === MAX_FILE_LINES && compare(row, top[top.length - 1]) >= 0) continue;
    if (top.length > 0 && compare(row, top[0]) < 0) {
      top.unshift(row);
      if (top.length > MAX_FILE_LINES) top.pop();
      continue;
    }
    let lo = 0;
    let hi = top.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compare(row, top[mid]) < 0) hi = mid;
      else lo = mid + 1;
    }
    top.splice(lo, 0, row);
    if (top.length > MAX_FILE_LINES) top.pop();
  }
  return top;
}

function collectFiles(main: Map<string, TouchedFile>, agents: SubagentInfo[]): { rows: FileRow[]; total: number } {
  if (agents.every((agent) => agent.touchedFiles.size === 0)) {
    // No overlap to merge. Rank the existing map entries and materialize
    // only the visible rows instead of copying the complete main history.
    const visible = visibleRows(main, main.size, (a, b) =>
      b[1].edits - a[1].edits || Math.max(0, b[1].lastAt) - Math.max(0, a[1].lastAt));
    return {
      rows: visible.map(([path, f]) => ({ path, mainEdits: f.edits, agentEdits: 0, agentCount: 0, lastAt: Math.max(0, f.lastAt) })),
      total: main.size,
    };
  }
  const rows = new Map<string, FileRow>();
  const row = (path: string) => {
    let r = rows.get(path);
    if (!r) rows.set(path, (r = { path, mainEdits: 0, agentEdits: 0, agentCount: 0, lastAt: 0 }));
    return r;
  };
  for (const [path, f] of main) {
    const r = row(path);
    r.mainEdits += f.edits;
    r.lastAt = Math.max(r.lastAt, f.lastAt);
  }
  for (const a of agents) {
    for (const [path, f] of a.touchedFiles) {
      const r = row(path);
      r.agentEdits += f.edits;
      r.agentCount++;
      r.lastAt = Math.max(r.lastAt, f.lastAt);
    }
  }
  return { rows: visibleRows(rows.values(), rows.size, compareRows), total: rows.size };
}

export function renderFiles(v: ViewContext, agents: SubagentInfo[]): string[] {
  const { t, theme, ctx } = v;
  const { rows, total } = collectFiles(v.transcript.touchedFiles, agents);
  if (total === 0) return emptyView(v, ICON.pencil, t.files, t.emptyFiles);

  const base = ctx.stdin.workspace?.project_dir ?? ctx.stdin.workspace?.current_dir;
  const lines = [header(v, ICON.pencil, t.files, String(total))];
  for (const r of rows) {
    const source = [
      r.mainEdits > 0 ? t.main : '',
      r.agentCount > 0 ? `${r.mainEdits > 0 ? '+' : ''}${r.agentCount} ${t.agentsSuffix}` : '',
    ].filter(Boolean).join(' ');
    const count = colorize(`✎${r.mainEdits + r.agentEdits}`.padEnd(4), theme.accent);
    lines.push(`${count} ${colorize(terminalLabel(displayPath(r.path, base)), theme.folder)}  ${colorize(source, theme.secondary)}`);
  }
  if (total > MAX_FILE_LINES) lines.push(colorize(`  +${total - MAX_FILE_LINES}`, theme.secondary));
  return lines;
}
