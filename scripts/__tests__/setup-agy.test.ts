/**
 * @covers scripts/setup-agy.mjs
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { configureAgyStatusLine, isAgentDashboardCommand } from '../setup-agy.mjs';

describe('setup-agy', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'setup-agy-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('recognizes agent-dashboard commands', () => {
    expect(isAgentDashboardCommand('agent-dashboard')).toBe(true);
    expect(isAgentDashboardCommand('npx -y github:Dont-Do-it-Now/agent-dashboard')).toBe(true);
    expect(isAgentDashboardCommand('node "E:/repo/dist/index.js"')).toBe(true);
    expect(isAgentDashboardCommand('custom-statusline.sh')).toBe(false);
  });

  it('skips when createDir is false and host directory does not exist', () => {
    const settingsPath = join(tempDir, 'missing-dir', 'settings.json');
    const result = configureAgyStatusLine({
      settingsPath,
      force: false,
      createDir: false,
      commandOverride: 'agent-dashboard',
    });
    expect(result.status).toBe('skipped-no-host');
  });

  it('preserves unrelated custom statusLine when force is false', () => {
    const hostDir = join(tempDir, '.gemini', 'antigravity-cli');
    mkdirSync(hostDir, { recursive: true });
    const settingsPath = join(hostDir, 'settings.json');
    writeFileSync(
      settingsPath,
      JSON.stringify({ statusLine: { type: 'command', command: 'my-custom-bar.sh' } }),
      'utf-8'
    );

    const result = configureAgyStatusLine({
      settingsPath,
      force: false,
      createDir: false,
      commandOverride: 'agent-dashboard',
    });

    expect(result.status).toBe('skipped-custom');
    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(saved.statusLine.command).toBe('my-custom-bar.sh');
  });

  it('configures statusLine automatically when missing or replacing npx command', () => {
    const hostDir = join(tempDir, '.gemini', 'antigravity-cli');
    mkdirSync(hostDir, { recursive: true });
    const settingsPath = join(hostDir, 'settings.json');
    writeFileSync(
      settingsPath,
      JSON.stringify({
        model: 'Gemini 4 Hydrogen (Medium)',
        statusLine: {
          type: 'command',
          command: 'npx -y github:Dont-Do-it-Now/agent-dashboard',
          enabled: true,
        },
      }),
      'utf-8'
    );

    const result = configureAgyStatusLine({
      settingsPath,
      force: false,
      createDir: false,
      commandOverride: 'agent-dashboard',
    });

    expect(result.status).toBe('updated');
    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(saved.model).toBe('Gemini 4 Hydrogen (Medium)');
    expect(saved.statusLine).toEqual({
      type: 'command',
      command: 'agent-dashboard',
      enabled: true,
      padding: 0,
      stack_with_default: false,
    });
  });
});
