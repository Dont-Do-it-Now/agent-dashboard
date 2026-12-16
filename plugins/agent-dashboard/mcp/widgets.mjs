import os from 'node:os';

const ICONS = {
  model: '🤖', 'model-with-reasoning': '🤖', reasoning: '🧠', provider: '🏢',
  context: '📊', 'context-remaining': '📊', 'context-used': '📊',
  tokens: '🔢', 'context-window-size': '🔢', 'used-tokens': '🔢',
  'total-input-tokens': '⬇️', 'total-output-tokens': '⬆️',
  cost: '💰', 'thread-credits': '💳', 'estimated-thread-cost': '💰',
  limit5h: '⏳', 'five-hour-limit': '⏳', limit7d: '📅', 'weekly-limit': '📅',
  project: '📁', 'project-name': '📁', 'current-dir': '📁',
  branch: '🌿', 'git-branch': '🌿', 'branch-changes': '📝', 'pull-request-number': '🔀',
  hostname: '💻', duration: '⏱', burnRate: '🔥', todos: '📋',
  state: '🤖', 'run-state': '🤖', tools: '🛠️', retry: '🔁',
  version: '📦', 'codex-version': '📦', permissions: '🔒', 'approval-mode': '✅',
  'thread-id': '🧵', 'thread-name': '🧵', 'thread-title': '🧵',
  'workspace-headline': '🏢', 'task-progress': '📋', 'fast-mode': '⚡',
  daybreak: '🌅', 'raw-output': '📄', profile: '👤',
};

export function formatItemValue(id, value, emoji = true) {
  const oldPrefix = {
    model: '◆ ', 'model-with-reasoning': '◆ ', project: '📁 ',
    'project-name': '📁 ', duration: '⏱ ', burnRate: '🔥 ',
  }[id];
  let content = String(value);
  if (oldPrefix && content.startsWith(oldPrefix)) content = content.slice(oldPrefix.length);
  if (emoji && ICONS[id]) return `${ICONS[id]} ${content}`;
  if (id === 'duration') return `Time: ${content}`;
  if (id === 'burnRate') return `Burn: ${content}`;
  return content;
}

const text = (value, color = 'status-metadata') => ({
  type: 'text', props: { color }, children: [String(value)],
});

function tokens(value) {
  if (!Number.isFinite(value)) return null;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(Math.round(value));
}

function duration(milliseconds) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

function limit(state, minutes, label, mode = 'remaining') {
  for (const account of state?.account?.rate_limits ?? []) {
    for (const window of [account.primary_limit, account.secondary_limit]) {
      if (window?.window_minutes !== minutes || !Number.isFinite(window.used_percent)) continue;
      let reset = '';
      if (Number.isFinite(window.resets_at)) {
        const seconds = Math.max(0, Math.round(window.resets_at - Date.now() / 1000));
        const minutesLeft = Math.floor(seconds / 60);
        reset = seconds < 60 ? `${seconds}s` : minutesLeft < 60 ? `${minutesLeft}m` : `${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m`;
        reset = ` (${reset})`;
      }
      const pct = mode === 'used'
        ? `${Math.round(Math.min(100, window.used_percent))}% used`
        : `${Math.round(Math.max(0, 100 - window.used_percent))}% left`;
      return text(`${label}: ${pct}${reset}`, 'status-limit');
    }
  }
  return null;
}

export function buildItems(state, { elapsedMs = 0, branch = null, limitMode = 'remaining' } = {}) {
  const thread = state?.thread ?? {};
  const model = thread.model ?? {};
  const usage = thread.usage ?? {};
  const context = usage.context ?? {};
  const total = usage.total ?? {};
  const cwd = thread.workspace?.cwd;
  const project = typeof cwd === 'string' ? cwd.split(/[\\/]/).filter(Boolean).pop() : null;
  const used = Number.isFinite(context.used_percentage) ? context.used_percentage : null;
  const filled = used === null ? 0 : Math.round(Math.max(0, Math.min(100, used)) / 10);
  const contextBar = used === null ? null : text(`ctx [${'█'.repeat(filled)}${'░'.repeat(10 - filled)}] ${Math.round(used)}%`, 'status-usage');
  const input = Number.isFinite(total.total_input_tokens) ? total.total_input_tokens : null;
  const output = Number.isFinite(total.output_tokens) ? total.output_tokens : null;
  const totalTokens = input !== null && output !== null ? input + output : null;
  const burn = totalTokens !== null && elapsedMs >= 60_000 ? Math.round(totalTokens / (elapsedMs / 60_000)) : null;
  const modelName = typeof model.display_name === 'string' && model.display_name ? model.display_name : null;
  const asText = (value, color) => typeof value === 'string' && value ? text(value, color) : null;
  const numberText = (value, color = 'status-usage') => Number.isFinite(value) ? text(tokens(value), color) : null;
  const modelLabel = modelName
    ? `◆ ${modelName}${model.reasoning_level ? ` (${model.reasoning_level})` : ''}`
    : null;
  const modelText = modelLabel ? text(modelLabel, 'status-model') : null;
  const projectText = project ? text(`📁 ${project}`, 'status-path') : null;
  const branchText = branch ? text(`(${branch})`, 'status-branch') : null;
  const usageText = tokens(context.used_tokens) !== null && tokens(context.context_window_size) !== null
    ? text(`${tokens(context.used_tokens)}/${tokens(context.context_window_size)}`, 'status-usage') : null;
  const costText = Number.isFinite(usage.cost?.total_cost_usd) ? text(`$${usage.cost.total_cost_usd.toFixed(2)}`) : null;
  const fiveHour = limit(state, 300, '5h', limitMode);
  const weekly = limit(state, 10080, '7d', limitMode);
  const runState = asText(thread.agent?.state, 'status-state');
  const version = state?.app?.cli_version ? text(`Codex ${state.app.cli_version}`) : null;
  const items = {
    model: modelText,
    'model-with-reasoning': modelText,
    reasoning: asText(model.reasoning_level, 'status-model'),
    'current-dir': asText(cwd, 'status-path'),
    'project-name': projectText,
    hostname: asText(os.hostname(), 'status-path'),
    'git-branch': branchText,
    'pull-request-number': null,
    'branch-changes': null,
    'run-state': runState,
    permissions: asText(thread.permissions?.display_name, 'status-mode'),
    'approval-mode': asText(thread.approval?.policy, 'status-mode'),
    'context-remaining': used === null ? null : text(`${Math.round(Math.max(0, 100 - used))}% remaining`, 'status-usage'),
    'context-used': used === null ? null : text(`${Math.round(used)}% used`, 'status-usage'),
    'five-hour-limit': fiveHour,
    'weekly-limit': weekly,
    'codex-version': version,
    'context-window-size': numberText(context.context_window_size),
    'used-tokens': numberText(context.used_tokens),
    'total-input-tokens': numberText(input),
    'total-output-tokens': numberText(output),
    'thread-credits': Number.isFinite(usage.cost?.total_credits) ? text(String(usage.cost.total_credits)) : null,
    'estimated-thread-cost': null,
    'thread-id': asText(thread.id, 'status-thread'),
    'fast-mode': model.service_tier === 'fast' ? text(model.service_tier_display_name || 'Fast') : null,
    daybreak: model.access_program && model.access_program !== 'standard' ? text(model.access_program) : null,
    'raw-output': state?.app?.display_mode === 'raw' ? text('raw') : null,
    'thread-name': asText(thread.name, 'status-thread'),
    'thread-title': null,
    'workspace-headline': asText(state?.account?.workspace?.headline),
    'task-progress': null,
    profile: asText(state?.config?.profile),
    provider: asText(model.provider, 'status-model'),
    context: contextBar,
    tokens: usageText,
    cost: costText,
    limit5h: fiveHour,
    limit7d: weekly,
    project: projectText,
    branch: branchText,
    duration: text(`⏱ ${duration(elapsedMs)}`),
    burnRate: text(`🔥 ${burn === null ? '—' : tokens(burn)}/min`),
    todos: text('Todos: —'),
    state: runState,
    tools: text('Tools: —'),
    retry: text('Retry: manual'),
    version,
  };
  return items;
}
