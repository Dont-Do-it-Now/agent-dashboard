/**
 * Context widgets - full display plus bar/percentage/usage sub-widgets
 * @handbook 3.3-widget-data-sources
 * @handbook 3.6-derived-widgets
 * @tested scripts/__tests__/widgets.test.ts
 */

import type { Widget } from './base.js';
import type { WidgetContext, ContextData } from '../types.js';
import { getColorForPercent, colorize, getSeparator, getTheme } from '../utils/colors.js';
import { formatOptionalTokens, calculatePercent } from '../utils/formatters.js';
import { renderProgressBar } from '../utils/progress-bar.js';

function count(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined || value === null) return fallback;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function sum(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : count(a + b);
}

function knownPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

async function getContextData(ctx: WidgetContext): Promise<ContextData | null> {
  const { context_window } = ctx.stdin;
  const usage = context_window?.current_usage;
  // Retain the legacy default for absent size; an explicitly invalid size
  // is unknown, not a valid denominator for computing a usage percentage.
  const size = count(context_window?.context_window_size, 200000);
  const contextSize = size !== null && size > 0 ? size : null;
  const officialPercent = context_window?.used_percentage;

  // Since 2.1.132 total_input_tokens is current context too. The dashboard
  // mod may supply only this value, without per-request usage.
  const inputTokens = usage
    ? sum(sum(count(usage.input_tokens), count(usage.cache_creation_input_tokens, 0)),
          count(usage.cache_read_input_tokens, 0))
    : count(context_window?.total_input_tokens);
  const outputTokens = usage ? count(usage.output_tokens, 0) : 0;
  const totalTokens = sum(inputTokens, outputTokens);
  const percentage = knownPercent(officialPercent)
    ? Math.round(officialPercent)
    : inputTokens !== null && contextSize !== null
      ? calculatePercent(inputTokens, contextSize)
      : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    contextSize,
    percentage,
  };
}

function renderBar(data: ContextData): string {
  return knownPercent(data.percentage) ? renderProgressBar(data.percentage) : colorize('—', getTheme().secondary);
}

function renderPercentage(data: ContextData): string {
  return knownPercent(data.percentage)
    ? colorize(`${data.percentage}%`, getColorForPercent(data.percentage))
    : colorize('—', getTheme().secondary);
}

function renderUsage(data: ContextData): string {
  return `${formatOptionalTokens(data.inputTokens)}/${formatOptionalTokens(data.contextSize)}`;
}

export const contextWidget: Widget<ContextData> = {
  id: 'context',
  name: 'Context',
  getData: getContextData,

  render(data: ContextData): string {
    return [renderBar(data), renderPercentage(data), renderUsage(data)].join(getSeparator());
  },
};

export const contextBarWidget: Widget<ContextData> = {
  id: 'contextBar',
  name: 'Context (Bar)',
  getData: getContextData,
  render: renderBar,
};

export const contextPercentageWidget: Widget<ContextData> = {
  id: 'contextPercentage',
  name: 'Context (Percentage)',
  getData: getContextData,
  render: renderPercentage,
};

export const contextUsageWidget: Widget<ContextData> = {
  id: 'contextUsage',
  name: 'Context (Usage)',
  getData: getContextData,
  render: renderUsage,
};
