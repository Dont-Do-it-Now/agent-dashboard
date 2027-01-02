/**
 * Todos view: the full todo / task list in list order.
 * @handbook 9.5-pane-views
 * @tested scripts/__tests__/pane-views.test.ts
 */

import { colorize } from '../utils/colors.js';
import { ICON } from '../utils/emoji.js';
import { terminalLabel } from '../utils/formatters.js';
import { extractTodoList } from '../utils/transcript-parser.js';
import { dim, emptyView, header, type ViewContext } from './shared.js';

export function renderTodos(v: ViewContext): string[] {
  const { t, theme } = v;
  const items = extractTodoList(v.transcript);
  if (items.length === 0) return emptyView(v, ICON.clipboard, t.todos, t.emptyTodos);

  let done = 0;
  const lines = [''];
  for (const item of items) {
    const content = terminalLabel(item.content);
    if (item.status === 'completed') {
      done++;
      lines.push(dim(v, `✓ ${content}`));
    }
    else if (item.status === 'in_progress') lines.push(colorize(`▶ ${content}`, theme.accent));
    else lines.push(`${colorize('○', theme.secondary)} ${content}`);
  }
  lines[0] = header(v, ICON.clipboard, t.todos, `${done}/${items.length}`);
  return lines;
}
