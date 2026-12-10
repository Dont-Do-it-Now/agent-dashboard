#!/usr/bin/env node

import { configureAgyStatusLine } from './setup-agy.mjs';

/**
 * Automatically register Antigravity CLI (agy) statusLine on global npm install
 * (`npm i -g ...`) when ~/.gemini/antigravity-cli already exists.
 * Never fails the npm install even if settings.json is unreadable or unwritable.
 */
function main() {
  if (process.env.npm_config_global !== 'true') {
    return;
  }

  try {
    const result = configureAgyStatusLine({
      force: false,
      createDir: false,
      commandOverride: 'agent-dashboard',
    });

    if (result.status === 'updated') {
      console.log(`[agent-dashboard] Configured Antigravity CLI statusLine in ${result.settingsPath}`);
    }
  } catch {
    // Never block npm install
  }
}

main();
