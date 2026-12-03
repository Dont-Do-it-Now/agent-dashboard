---
name: agent-dashboard-update
description: Update the Agent Dashboard plugin in Claude Code and Codex CLI when a newer version is available.
---

# Agent Dashboard Plugin Update

Use this skill when the user asks to update the Agent Dashboard plugin itself
in Claude Code or Codex CLI.

1. Refresh Claude metadata with `claude plugin marketplace update agent-dashboard --json` and Codex metadata with `codex plugin marketplace upgrade agent-dashboard`.
2. Read installed and available entries with `claude plugin list --json`, `claude plugin list --available --json`, `codex plugin list --json`, and `codex plugin list --available --json`.
3. Update only stale installations. If both are current, report that no change was made.
4. Report each host independently. Updating one host does not update the other host's separate plugin installation.

Official update commands:

- Claude plugin: `claude plugin update agent-dashboard@agent-dashboard --json`
- Codex plugin: close all Codex sessions, refresh the marketplace, then run
  `codex plugin add agent-dashboard@agent-dashboard`; Codex has no separate
  plugin-update subcommand.

Do not read or print credentials, OAuth files, or full host configuration files.
