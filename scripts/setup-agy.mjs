#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_INDEX = resolve(__dirname, '..', 'dist', 'index.js');
const SETTINGS_PATH = join(homedir(), '.gemini', 'antigravity-cli', 'settings.json');

function hasGlobalCommand(cmd) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(checker, [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main() {
  if (!existsSync(DIST_INDEX)) {
    console.error(`dist/index.js not found at ${DIST_INDEX}. Run "npm run build" first.`);
    process.exit(1);
  }

  let settings = {};
  if (existsSync(SETTINGS_PATH)) {
    try {
      settings = JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8'));
    } catch (error) {
      console.error(`Failed to parse ${SETTINGS_PATH}: ${error.message}`);
      process.exit(1);
    }
  } else {
    mkdirSync(dirname(SETTINGS_PATH), { recursive: true });
  }

  const command = hasGlobalCommand('agent-dashboard')
    ? 'agent-dashboard'
    : `node "${DIST_INDEX.replace(/\\/g, '/')}"`;

  settings.statusLine = {
    type: 'command',
    command,
    enabled: true,
    padding: 0,
    stack_with_default: false,
  };

  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
  console.log(`Updated ${SETTINGS_PATH}`);
  console.log(`statusLine.command = ${command}`);
  if (command !== 'agent-dashboard') {
    console.log('Tip: run "npm link" and re-run "npm run setup:agy" to use the short "agent-dashboard" command.');
  }
}

main();
