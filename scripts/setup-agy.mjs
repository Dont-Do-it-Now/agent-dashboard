#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_INDEX = resolve(__dirname, '..', 'dist', 'index.js');
const DEFAULT_SETTINGS_PATH = join(homedir(), '.gemini', 'antigravity-cli', 'settings.json');

function hasGlobalCommand(cmd) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(checker, [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function isAgentDashboardCommand(command) {
  if (typeof command !== 'string') return false;
  return /\bagent-dashboard\b/i.test(command) || /dist[/\\]index\.js\b/i.test(command);
}

/**
 * Configure Antigravity CLI (agy) settings.json statusLine entry.
 */
export function configureAgyStatusLine(options = {}) {
  const {
    settingsPath = DEFAULT_SETTINGS_PATH,
    force = true,
    createDir = true,
    commandOverride,
    distIndex = DIST_INDEX,
  } = options;

  if (!commandOverride && !existsSync(distIndex)) {
    return { status: 'missing-dist', settingsPath };
  }

  const settingsDir = dirname(settingsPath);
  if (!existsSync(settingsDir)) {
    if (!createDir) {
      return { status: 'skipped-no-host', settingsPath };
    }
    mkdirSync(settingsDir, { recursive: true });
  }

  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    } catch (error) {
      return { status: 'invalid-json', settingsPath, error: error.message };
    }
  }

  const existingCommand = settings?.statusLine?.command;
  if (!force && typeof existingCommand === 'string' && existingCommand.trim() && !isAgentDashboardCommand(existingCommand)) {
    return { status: 'skipped-custom', settingsPath, existingCommand };
  }

  const command =
    commandOverride ||
    (hasGlobalCommand('agent-dashboard') ? 'agent-dashboard' : `node "${distIndex.replace(/\\/g, '/')}"`);

  settings.statusLine = {
    type: 'command',
    command,
    enabled: true,
    padding: 0,
    stack_with_default: false,
  };

  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
  return { status: 'updated', settingsPath, command };
}

function main() {
  const result = configureAgyStatusLine({ force: true, createDir: true });

  if (result.status === 'missing-dist') {
    console.error(`dist/index.js not found at ${DIST_INDEX}. Run "npm run build" first.`);
    process.exit(1);
  }

  if (result.status === 'invalid-json') {
    console.error(`Failed to parse ${result.settingsPath}: ${result.error}`);
    process.exit(1);
  }

  console.log(`Updated ${result.settingsPath}`);
  console.log(`statusLine.command = ${result.command}`);
  if (result.command !== 'agent-dashboard') {
    console.log('Tip: run "npm link" and re-run "npm run setup:agy" to use the short "agent-dashboard" command.');
  }
}

function isInvokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  main();
}
