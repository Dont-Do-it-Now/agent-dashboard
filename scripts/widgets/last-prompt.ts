/**
 * Last Prompt widget - displays the most recent user prompt in the session
 * Data source: history.jsonl in the config dir (contains only actual user input)
 * @handbook 3.3-widget-data-sources
 * @tested scripts/__tests__/widgets.test.ts
 */

import { stripVTControlCharacters } from 'node:util';
import type { Widget } from './base.js';
import type { WidgetContext, LastPromptData } from '../types.js';
import { colorize, getTheme } from '../utils/colors.js';
import { ICON } from '../utils/emoji.js';
import { truncate } from '../utils/formatters.js';
import { getLastUserPrompt } from '../utils/history-parser.js';

export const lastPromptWidget: Widget<LastPromptData> = {
  id: 'lastPrompt',
  name: 'Last Prompt',

  async getData(ctx: WidgetContext): Promise<LastPromptData | null> {
    const sessionId = ctx.stdin.session_id;
    if (!sessionId) return null;

    return getLastUserPrompt(sessionId);
  },

  render(data: LastPromptData, _ctx: WidgetContext): string {
    const theme = getTheme();
    const stamp = data.timestamp;
    const date = typeof stamp === 'string' || typeof stamp === 'number' ? new Date(stamp) : null;
    const timeStr = date && Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 5) : '—';
    // Prompt text is user-controlled. Strip terminal escapes before adding
    // trusted widget color, and collapse remaining control characters.
    const text = stripVTControlCharacters(data.text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    return `${ICON.speech} ${colorize(timeStr, theme.secondary)} ${truncate(text, 60)}`;
  },
};
