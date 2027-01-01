/**
 * @handbook 8.1-test-structure
 * @covers scripts/utils/antigravity-stdin.ts
 */
import { describe, it, expect } from 'vitest';
import {
  isAntigravityHost,
  normalizeStdinInput,
  parseAntigravityQuota,
} from '../utils/antigravity-stdin.js';
import { rateLimit5hWidget, rateLimit7dWidget } from '../widgets/rate-limit.js';
import type { StdinInput, WidgetContext } from '../types.js';
import { MOCK_TRANSLATIONS, MOCK_CONFIG, MOCK_STDIN } from './fixtures.js';

function createAntigravityStdin(overrides: Partial<StdinInput> = {}): StdinInput {
  return {
    product: 'antigravity',
    cwd: '/repo/app',
    model: {
      id: 'Gemini 4 Argon (Medium)',
      display_name: 'Gemini 4 Argon (Medium)',
      effort: 'medium',
    },
    workspace: {
      current_dir: '/repo/app',
      project_dir: '/repo/app',
    },
    context_window: {
      total_input_tokens: 10000,
      total_output_tokens: 2000,
      context_window_size: 1048576,
      used_percentage: 14.24,
      remaining_percentage: 85.76,
      current_usage: {
        input_tokens: 8000,
        output_tokens: 500,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 2000,
      },
    },
    cost: {
      total_cost_usd: undefined as unknown as number,
      total_usd: 0.4213,
      subagent_usd: 0,
      estimated: false,
    },
    conversation_title: 'Fix status line',
    quota: {
      'gemini-weekly': {
        remaining_fraction: 0.9378,
        reset_time: '2026-07-06T07:50:32Z',
        reset_in_seconds: 560580,
      },
    },
    ...overrides,
  };
}

describe('antigravity-stdin adapter', () => {
  it('identifies antigravity host by product field', () => {
    expect(isAntigravityHost(createAntigravityStdin())).toBe(true);
    expect(isAntigravityHost(MOCK_STDIN)).toBe(false);
  });

  it('leaves non-antigravity stdin untouched', () => {
    const result = normalizeStdinInput(MOCK_STDIN);
    expect(result).toBe(MOCK_STDIN);
  });

  it('maps total_usd, model.effort, and conversation_title for antigravity', () => {
    const normalized = normalizeStdinInput(createAntigravityStdin());
    expect(normalized.cost.total_cost_usd).toBe(0.4213);
    expect(normalized.effort).toEqual({ level: 'medium' });
    expect(normalized.session_name).toBe('Fix status line');
  });

  it('converts gemini-weekly quota into seven_day UsageLimits', () => {
    const limits = parseAntigravityQuota(createAntigravityStdin());
    expect(limits).not.toBeNull();
    expect(limits?.five_hour).toBeNull();
    expect(limits?.seven_day?.utilization).toBeCloseTo(6.22, 2);
    expect(limits?.seven_day?.resets_at).toBe('2026-07-06T07:50:32Z');
  });

  it('returns null when quota is absent', () => {
    const limits = parseAntigravityQuota(createAntigravityStdin({ quota: undefined }));
    expect(limits).toBeNull();
  });

  it('hides rateLimit5h warning on antigravity when no quota is present', async () => {
    const ctx: WidgetContext = {
      stdin: createAntigravityStdin({ quota: undefined }),
      config: MOCK_CONFIG,
      translations: MOCK_TRANSLATIONS,
      rateLimits: null,
    };
    expect(await rateLimit5hWidget.getData(ctx)).toBeNull();
    expect(await rateLimit7dWidget.getData(ctx)).toBeNull();
  });

  it('renders 7d quota on antigravity when quota is mapped', async () => {
    const stdin = createAntigravityStdin();
    const ctx: WidgetContext = {
      stdin,
      config: MOCK_CONFIG,
      translations: MOCK_TRANSLATIONS,
      rateLimits: parseAntigravityQuota(stdin),
    };
    expect(await rateLimit5hWidget.getData(ctx)).toBeNull();
    const sevenDay = await rateLimit7dWidget.getData(ctx);
    expect(sevenDay?.utilization).toBe(6);
    expect(sevenDay?.resetsAt).toBe('2026-07-06T07:50:32Z');
  });
  it.each([
    ['gemini-5h', rateLimit5hWidget, 'gemini-20%', 'claude---'],
    ['3p-5h', rateLimit5hWidget, 'gemini---', 'claude-20%'],
    ['gemini-weekly', rateLimit7dWidget, 'gemini-20%', 'claude---'],
    ['3p-weekly', rateLimit7dWidget, 'gemini---', 'claude-20%'],
  ] as const)('renders a standalone %s quota', async (bucket, widget, gemini, claude) => {
    const stdin = createAntigravityStdin({ quota: { [bucket]: { remaining_fraction: 0.8 } } });
    const ctx: WidgetContext = {
      stdin, config: MOCK_CONFIG, translations: MOCK_TRANSLATIONS, rateLimits: parseAntigravityQuota(stdin),
    };
    const data = await widget.getData(ctx);
    expect(data).not.toBeNull();
    const rendered = widget.render(data!, ctx).replace(/\x1b\[[0-9;]*m/g, '');
    expect(rendered).toContain(gemini);
    expect(rendered).toContain(claude);
  });
});
