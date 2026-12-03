---
name: agent-dashboard
description: Configure and explain the native Agent Dashboard integration for Codex CLI.
---

# Agent Dashboard for Codex

Use this skill when the user asks to install, configure, or inspect Agent Dashboard in Codex CLI.

## Interactive Codex layout setup

When the user asks to configure the Codex status line, launch `../../mcp/setup.mjs` relative to this skill's installed `SKILL.md` in a visible interactive terminal. Do not run it through a non-interactive tool or take over the user's terminal input. On Windows, resolve that path and use `Start-Process` to open a visible PowerShell window running `node` with the script path; on other systems give the user the resolved `node` command to run in a terminal. Tell the user to select and reorder items, then save in that window. Codex CLI does not register Claude's `/agent-dashboard:setup` slash command; invoke this skill via `$agent-dashboard` instead.

## Supported behavior

- Keep the integration native to Codex CLI. Do not create a wrapper, daemon, supervisor, or external server.
- Explain that Codex plugin installation is performed by `codex plugin`, not `npx`.
- Use the repository's documented configuration and status commands only when they are supported by the installed Codex version.
- Do not invent token, quota, reset-time, or status fields that the host does not expose.
- The Codex footer provider is implemented through the official MCP statusline contract: `tools/list` advertises one `statusline` entrypoint and `resources/read` renders the thread snapshot.

## Setup guidance

1. Check the installed version with `codex --version`.
2. Check plugin support with `codex features list` and `codex plugin --help`.
3. Follow the repository README for the current Agent Dashboard setup steps.
4. Enable the official experimental host feature with `codex features enable tui_extensions_statusline` when it is not already enabled.
5. Select the installed `Agent Dashboard` provider once under `/statusline`; Codex persists that provider selection and polls it automatically for every displayed thread.
6. Use the interactive setup above to choose and order the layout. Existing preset-only configurations are still supported in `%APPDATA%\\agent-dashboard\\codex-statusline.json` on Windows, or `$XDG_CONFIG_HOME/agent-dashboard/codex-statusline.json` on other systems:

   ```json
   { "preset": "detailed" }
   ```

   Supported presets are `compact`, `normal`, and `detailed`. Restart the Codex TUI after changing the file.
7. If a requested statusline or usage field is not exposed by the host, state that limitation and provide the manual configuration guidance instead.

## Safety

Never store credentials, OAuth tokens, or API keys in Agent Dashboard configuration. Preserve existing user settings and ask before replacing them.
