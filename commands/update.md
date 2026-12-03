---
description: Update the Agent Dashboard plugin in every available host
allowed-tools: Bash(claude:*), Bash(codex:*), Bash(node:*), Read
---

# Agent Dashboard Plugin Update

Update the Agent Dashboard plugin itself. Claude Code and Codex keep separate
plugin installations, so process each available host independently.

## Claude Code

Refresh the configured marketplace and update the plugin:

```bash
claude plugin marketplace update agent-dashboard --json
claude plugin update agent-dashboard@agent-dashboard --json
```

If the installed version is already current, report that no change was made.

## Codex CLI

Refresh the marketplace and inspect the installed and available plugin entries:

```bash
codex plugin marketplace upgrade agent-dashboard
codex plugin list --json
codex plugin list --available --json
```

Only when the installed version is stale, and after all Codex sessions are
closed, update the plugin with:

```bash
codex plugin add agent-dashboard@agent-dashboard
```

Codex has no separate plugin-update subcommand. If the cache is locked or the
add operation reports an access-denied/file-in-use error, do not retry in a loop;
report the error and ask the user to close every Codex process before retrying.

Report the installed version and whether either host changed. Never update Claude
Code or Codex CLI itself from this command.
