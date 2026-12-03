#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { defaultConfigPath } from './config.mjs';
import { getPreview } from './preview.mjs';
import { formatItemValue } from './widgets.mjs';

const presets = {
  compact: [['model', 'context', 'limit5h', 'limit7d', 'state']],
  normal: [['model', 'context', 'tokens', 'cost', 'limit5h', 'limit7d'], ['project', 'branch', 'duration', 'burnRate', 'todos', 'state']],
  detailed: [['model', 'context', 'tokens', 'cost', 'limit5h', 'limit7d'], ['project', 'branch', 'duration', 'burnRate'], ['todos', 'state', 'tools', 'retry', 'version']],
};
const koLabels = {
  model: '모델', 'model-with-reasoning': '모델 및 추론 수준', reasoning: '추론 수준', provider: '모델 제공자',
  context: '컨텍스트 사용량', 'context-remaining': '남은 컨텍스트', 'context-used': '사용한 컨텍스트', tokens: '컨텍스트 토큰',
  'context-window-size': '컨텍스트 크기', 'used-tokens': '사용한 토큰', 'total-input-tokens': '전체 입력 토큰', 'total-output-tokens': '전체 출력 토큰',
  cost: '비용', 'thread-credits': '스레드 크레딧', 'estimated-thread-cost': '예상 비용', limit5h: '5시간 한도', limit7d: '7일 한도',
  'five-hour-limit': '5시간 한도 (Codex)', 'weekly-limit': '주간 한도 (Codex)', project: '프로젝트', branch: 'Git 브랜치',
  'current-dir': '현재 경로', 'project-name': '프로젝트 이름', hostname: '호스트 이름', 'git-branch': 'Git 브랜치 (Codex)',
  'pull-request-number': '풀 리퀘스트 번호', 'branch-changes': '브랜치 변경량', duration: '세션 시간', burnRate: '토큰 소모 속도',
  todos: '할 일 상태', state: '에이전트 상태', 'run-state': '실행 상태', tools: '도구 상태', retry: '재시도 방식', version: 'Codex 버전',
  'codex-version': 'Codex 버전 (Codex)', permissions: '권한', 'approval-mode': '승인 모드', 'thread-id': '스레드 ID',
  'thread-name': '스레드 이름', 'thread-title': '스레드 제목', 'workspace-headline': '워크스페이스 제목', 'task-progress': '작업 진행률',
  'fast-mode': '빠른 모드', daybreak: 'Daybreak', 'raw-output': '원시 출력', profile: '프로필',
};
const labels = {
  en: {
    title: 'Agent Dashboard - status line setup', tabs: ['Language', 'Emoji', 'Layout', 'Items', 'Review'],
    language: 'Choose language', emoji: 'Show emoji', yes: 'On', no: 'Off', layout: 'Choose starting layout',
    current: 'Current configuration', compact: 'Compact (1 row)', normal: 'Normal (2 rows)', detailed: 'Detailed (3 rows)', empty: 'Start empty',
    preview: 'Preview: example values', selected: 'Selected', example: 'Example', status: 'Status line preview',
    unsupported: 'unsupported', none: '(no items selected)', hint: 'Examples are not live values.',
    choose: 'Up/Down: choose  Left/Right: tab  Enter: next  Esc/q: cancel',
    chooseBack: 'Up/Down: choose  Left/Right: tab  Enter: next  Esc/q: cancel',
    itemsHelp: 'Up/Down: choose  Space: toggle  +/-: reorder  1-3: row',
    next: 'Left/Right: tab  Enter: next  PgUp/PgDn: preview  Esc/q: cancel',
    reviewHelp: 'Up/Down: scroll  Left: back  Enter: save  Esc/q: cancel',
    review: 'Selected items in order:', row: 'Row', save: 'Saved', cancel: 'Setup cancelled.', fail: 'Could not save settings',
    small: 'Resize the terminal to at least 65 columns and 12 rows. Press q to cancel.',
  },
  ko: {
    title: 'Agent Dashboard - 상태줄 설정', tabs: ['언어', '이모지', '구성', '항목', '확인'],
    language: '언어 선택', emoji: '이모지 표시', yes: '사용', no: '사용 안 함', layout: '시작 구성 선택',
    current: '현재 설정', compact: '간단 (1줄)', normal: '보통 (2줄)', detailed: '자세히 (3줄)', empty: '빈 구성으로 시작',
    preview: '미리보기: 예시 값', selected: '선택 항목', example: '예시', status: '상태줄 미리보기',
    unsupported: '지원 안 함', none: '(선택한 항목 없음)', hint: '표시된 값은 실제 값이 아닌 예시입니다.',
    choose: '위/아래: 선택  좌/우: 탭 이동  Enter: 다음  Esc/q: 취소',
    chooseBack: '위/아래: 선택  좌/우: 탭 이동  Enter: 다음  Esc/q: 취소',
    itemsHelp: '위/아래: 선택  Space: 체크  +/-: 순서  1-3: 줄 지정',
    next: '좌/우: 탭 이동  Enter: 다음  PgUp/PgDn: 미리보기  Esc/q: 취소',
    reviewHelp: '위/아래: 이동  왼쪽: 이전  Enter: 저장  Esc/q: 취소',
    review: '선택한 항목 순서:', row: '줄', save: '저장됨', cancel: '설정이 취소되었습니다.', fail: '설정 저장 실패',
    small: '터미널 크기를 65열, 12행 이상으로 늘려주세요. q: 취소',
  },
};
const configPath = defaultConfigPath();

function readConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}
function safe(value) { return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' '); }
function cellWidth(value) {
  let width = 0;
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === 0xfe0f || code === 0x200d || (code >= 0x300 && code <= 0x36f)) continue;
    width += code >= 0x1f000 || (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) ? 2 : 1;
  }
  return width;
}
function fit(value, width) {
  let result = '';
  for (const character of safe(value)) {
    if (cellWidth(result + character) > width) break;
    result += character;
  }
  return result + ' '.repeat(Math.max(0, width - cellWidth(result)));
}
function wrap(value, width) {
  const lines = [''];
  for (const character of safe(value)) {
    if (cellWidth(lines[lines.length - 1] + character) > width) lines.push('');
    lines[lines.length - 1] += character;
  }
  return lines;
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Agent Dashboard setup requires an interactive terminal.');
  process.exit(1);
}
let config;
let preview;
try {
  config = readConfig();
  preview = getPreview();
  if (!Array.isArray(preview?.items) || !preview.items.length) throw new Error('No status line items available');
} catch (error) {
  console.error(`Cannot open setup: ${error.message}`);
  process.exit(1);
}
const items = preview.items;
const byId = new Map(items.map((item) => [item.id, item]));
const initialRows = Array.isArray(config.rows) && config.rows.every(Array.isArray)
  ? config.rows : Array.isArray(config.items) ? [config.items] : (presets[config.preset] ?? presets.detailed);
let language = config.language === 'ko' ? 'ko' : 'en';
let emoji = config.emoji !== false;
let selected = new Set();
let ordered = [];
let rowOf = new Map();
function useRows(rows) {
  const flat = rows.flat().filter((id) => typeof id === 'string' && byId.has(id));
  const known = [...new Set(flat)];
  selected = new Set(known);
  rowOf = new Map();
  rows.forEach((row, index) => row.forEach((id) => { if (byId.has(id) && !rowOf.has(id)) rowOf.set(id, Math.min(index, 2)); }));
  ordered = [...known, ...items.map((item) => item.id).filter((id) => !selected.has(id))];
}
function selectedRows() {
  const rows = [[], [], []];
  for (const id of ordered) if (selected.has(id)) rows[rowOf.get(id) ?? 0].push(id);
  while (rows.length > 1 && rows[rows.length - 1].length === 0) rows.pop();
  return rows;
}
useRows(initialRows);
let stage = 0;
let choice = 0;
let chosenLayout = null;
let cursor = 0;
let reviewCursor = 0;
let scroll = 0;
let previewScroll = 0;
let finished = false;
let displayedRows = [];
let displayedWidth = 0;
let displayedHeight = 0;
function paint(rows, width, height) {
  let output = '';
  if (width !== displayedWidth || height !== displayedHeight) {
    output = '\x1b[2J'; displayedRows = []; displayedWidth = width; displayedHeight = height;
  }
  for (let index = 0; index < Math.max(rows.length, displayedRows.length); index += 1) {
    const line = rows[index] ?? '';
    if (line !== displayedRows[index]) output += `\x1b[${index + 1};1H${line}\x1b[K`;
  }
  displayedRows = rows;
  if (output) process.stdout.write(output);
}
function label(id) { return language === 'ko' ? (koLabels[id] ?? byId.get(id)?.label ?? id) : (byId.get(id)?.label ?? id); }
function value(id) {
  const result = byId.get(id)?.value;
  return result == null ? null : formatItemValue(id, safe(result), emoji);
}
function layoutRows(id) {
  if (id === chosenLayout) return selectedRows();
  return id === 'current' ? initialRows : id === 'empty' ? [[]] : presets[id];
}
function draw() {
  const t = labels[language];
  const width = process.stdout.columns || 80;
  const height = process.stdout.rows || 24;
  if (width < 65 || height < 12) { paint([t.small], width, height); return; }
  const listWidth = Math.min(38, Math.max(28, Math.floor(width * 0.35)));
  const previewWidth = width - listWidth - 4;
  const visible = height - 7;
  const layouts = ['current', 'compact', 'normal', 'detailed', 'empty'];
  const choices = stage === 0 ? ['English', '한국어'] : stage === 1 ? [t.yes, t.no] : layouts.map((id) => t[id]);
  const position = stage === 0 ? (language === 'ko' ? 1 : 0) : stage === 1 ? (emoji ? 0 : 1) : choice;
  const reviewItems = selectedRows().flatMap((row, index) => row.map((id) => `${index + 1}${language === 'ko' ? '줄' : ': ' } ${label(id)}`));
  const list = stage <= 2 ? [stage === 0 ? t.language : stage === 1 ? t.emoji : t.layout, '', ...choices.map((entry, index) => `${index === position ? '>' : ' '} (${index === position ? '*' : ' '}) ${entry}`)]
    : stage === 3 ? ordered.map((id, index) => `${index === cursor ? '>' : ' '} [${selected.has(id) ? 'x' : ' '}] ${selected.has(id) ? `${(rowOf.get(id) ?? 0) + 1}` : '-'} ${byId.get(id)?.available === false ? `(${t.unsupported}) ` : ''}${label(id)}`)
      : [t.review, '', ...reviewItems];
  const active = stage <= 2 ? position + 2 : stage === 3 ? cursor : reviewCursor;
  scroll = Math.max(0, Math.min(scroll, Math.max(0, list.length - visible)));
  if (active < scroll) scroll = active;
  if (active >= scroll + visible) scroll = active - visible + 1;
  const previewRows = stage === 2 ? layoutRows(layouts[choice]) : selectedRows();
  const focus = stage === 3 ? ordered[cursor] : null;
  const details = focus ? [`${t.selected}: ${label(focus)}`, `${t.example}: ${value(focus) ?? '-'}`, ''] : [];
  const rendered = previewRows.flatMap((row, index) => {
    const text = row.map((id) => value(id) ?? `[${label(id)}]`).join(' ') || t.none;
    return [`${t.row} ${index + 1}:`, ...wrap(text, previewWidth)];
  });
  const right = [t.preview, '', ...details, `${t.status}:`, ...rendered];
  const rightVisible = visible - 1;
  previewScroll = Math.max(0, Math.min(previewScroll, Math.max(0, right.length - rightVisible)));
  const page = right.slice(previewScroll, previewScroll + rightVisible);
  while (page.length < rightVisible) page.push('');
  page.push(right.length > rightVisible ? `PgUp/PgDn: ${previewScroll + 1}-${Math.min(previewScroll + rightVisible, right.length)}/${right.length}` : t.hint);
  const tabs = t.tabs.map((entry, index) => index === stage ? `[> ${index + 1}. ${entry} <]` : `${index + 1}. ${entry}`).join('  ');
  const rows = [t.title, fit(tabs, width - 1), ''];
  for (let index = 0; index < visible; index += 1) rows.push(`${fit(list[scroll + index] ?? '', listWidth)} | ${fit(page[index] ?? '', previewWidth)}`);
  rows.push('', fit(stage === 0 ? t.choose : stage <= 2 ? t.chooseBack : stage === 3 ? t.itemsHelp : t.reviewHelp, width - 1));
  rows.push(fit(stage === 3 ? t.next : 'PgUp/PgDn: ' + (language === 'ko' ? '미리보기' : 'preview'), width - 1));
  paint(rows, width, height);
}
function close(message, exitCode = 0) {
  if (finished) return;
  finished = true;
  process.stdin.setRawMode(false);
  process.stdin.pause();
  process.stdout.write('\x1b[?25h\x1b[?1049l');
  if (message) (exitCode ? console.error : console.log)(message);
  process.exitCode = exitCode;
}
function save() {
  const t = labels[language];
  try {
    const latest = readConfig();
    latest.language = language;
    latest.emoji = emoji;
    latest.rows = selectedRows();
    latest.items = latest.rows.flat();
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const temp = `${configPath}.${process.pid}.tmp`;
    try { fs.writeFileSync(temp, `${JSON.stringify(latest, null, 2)}\n`, 'utf8'); fs.renameSync(temp, configPath); }
    finally { try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    close(`${t.save}: ${configPath}`);
  } catch (error) { close(`${t.fail}: ${error.message}`, 1); }
}
readline.emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?1049h\x1b[?25l');
process.once('uncaughtException', (error) => close(`Setup failed: ${error.message}`, 1));
process.once('SIGTERM', () => close(labels[language].cancel, 1));
process.stdout.on('resize', draw);
process.stdin.on('keypress', (character, key = {}) => {
  if (key.name === 'escape' || key.name === 'q' || (key.ctrl && key.name === 'c')) return close(labels[language].cancel);
  if ((process.stdout.columns || 80) < 65 || (process.stdout.rows || 24) < 12) return;
  if (key.name === 'pageup') previewScroll -= Math.max(1, (process.stdout.rows || 24) - 8);
  if (key.name === 'pagedown') previewScroll += Math.max(1, (process.stdout.rows || 24) - 8);
  if ((key.name === 'backspace' || key.name === 'left') && stage > 0) { stage -= 1; scroll = 0; previewScroll = 0; }
  else if (key.name === 'return' || key.name === 'right') {
    if (stage === 2) {
      const id = ['current', 'compact', 'normal', 'detailed', 'empty'][choice];
      if (id !== chosenLayout) { useRows(id === 'current' ? initialRows : id === 'empty' ? [[]] : presets[id]); chosenLayout = id; cursor = 0; }
    }
    if (stage === 4) { if (key.name === 'return') return save(); return; }
    stage += 1; scroll = 0; previewScroll = 0; reviewCursor = 0;
  } else if (stage === 0) {
    if (key.name === 'up') language = 'en';
    if (key.name === 'down') language = 'ko';
  } else if (stage === 1) {
    if (key.name === 'up') emoji = true;
    if (key.name === 'down') emoji = false;
  } else if (stage === 2) {
    if (key.name === 'up') choice = Math.max(0, choice - 1);
    if (key.name === 'down') choice = Math.min(4, choice + 1);
    if (key.name === 'up' || key.name === 'down') previewScroll = 0;
  } else if (stage === 3) {
    if (key.name === 'up') cursor = Math.max(0, cursor - 1);
    if (key.name === 'down') cursor = Math.min(ordered.length - 1, cursor + 1);
    const id = ordered[cursor];
    if (key.name === 'space') {
      if (selected.has(id)) selected.delete(id);
      else if (byId.get(id)?.available !== false) { selected.add(id); if (!rowOf.has(id)) rowOf.set(id, 0); }
    }
    if (['1', '2', '3'].includes(character) && selected.has(id)) rowOf.set(id, Number(character) - 1);
    if (character === '-' && cursor > 0) { [ordered[cursor - 1], ordered[cursor]] = [ordered[cursor], ordered[cursor - 1]]; cursor -= 1; }
    if ((character === '+' || character === '=') && cursor < ordered.length - 1) { [ordered[cursor + 1], ordered[cursor]] = [ordered[cursor], ordered[cursor + 1]]; cursor += 1; }
  } else {
    if (key.name === 'up') reviewCursor = Math.max(0, reviewCursor - 1);
    if (key.name === 'down') reviewCursor = Math.min(selected.size + 1, reviewCursor + 1);
  }
  draw();
});
draw();
