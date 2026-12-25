Connect work and personal YouTrack servers inside BB with strict per-project scoping, local SQLite caching, and server-side token isolation.

## What you get

- **Multi-instance setup**: Configure one or more YouTrack instances, verify connectivity, and cache project codes and issue cards in SQLite while keeping Permanent Tokens in a server-side `0600` plugin secrets file that never reaches the browser.
- **No-guessing project mapping**: Map each BB project to a YouTrack instance and optional project codes in **Settings -> YouTrack**. Unmapped and projectless threads never guess prefixes or linkify tokens such as `UTF-8` or `HTTP-2`.
- **Autolinks and inline cards**: Real issue keys (`DEV-123`) and existing links to YouTrack issues in messages become interactive links with hover previews (summary, state, assignee, optional AI summary). Click to open in the thread side panel, or Cmd/Ctrl+click (or middle-click) to open in YouTrack. Messages can also render inline cards with `::youtrack{id="DEV-123"}`.
- **Composer `@`-mentions**: Search YouTrack issues by ID or text and attach compact structured context (ID, URL, metadata, description, related issues) when sending a prompt.
- **Many-to-many thread links**: Auto-attach issues from `@`-mentions, pasted issue URLs, or mapped git branch names, surfaced in sidebar badges, the thread header issue menu, the thread context card, and the `YouTrack` thread side tab.
- **Read-only YouTrack sidebar**: Browse issues across all instances or one instance as a list or state-grouped board, search with native YouTrack queries, save custom filters, view proxied attachments and comments, and launch a new linked thread.
- **Optional AI issue summaries**: Generate 2-3 sentence summaries cached in SQLite using any AI provider configured in BB, automatically skipping short issues and refreshing when an issue or prompt changes.

## CLI and agent workflow

Manage instances, mappings, thread bindings, links, issue details, and summary settings from the terminal or an agent thread with `bb youtrack status`, `bb youtrack instances`, `bb youtrack instance add`, `bb youtrack map list`, `bb youtrack map set`, `bb youtrack map bulk`, `bb youtrack bind`, `bb youtrack attach`, `bb youtrack detach`, `bb youtrack threads`, `bb youtrack show`, and `bb youtrack summary-config` (all supporting `--json`). A bundled `youtrack-bb` skill documents these commands for agents.

## Requirements

- At least one reachable [YouTrack](https://www.jetbrains.com/youtrack/) Cloud or Server instance and a YouTrack Permanent Token per instance.
- Optional: a configured AI provider in BB if you enable automatic AI issue summaries.
