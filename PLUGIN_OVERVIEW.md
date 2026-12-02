Work with one or more YouTrack instances right inside BB without pasting links by hand or exposing Permanent Tokens to the browser.

## What you get

- **Multi-instance support**: Connect work and personal YouTrack servers, test connectivity, and cache project short names and issue cards in SQLite while keeping Permanent Tokens strictly in BB's server-side secret storage.
- **Zero-guessing project mapping**: Map each BB project to a specific YouTrack instance and project codes. Unmapped and projectless threads never guess prefixes or linkify unrelated tokens like `UTF-8` or `HTTP-2`.
- **Autolinks and rich cards**: Real issue keys (`DEV-123`) in messages become clickable links with hover previews (summary, state, assignee). Click to open the issue in BB's thread side panel, or Cmd/Ctrl+click to open in YouTrack. Assistant replies can also emit `::youtrack{id="DEV-123"}`.
- **Composer `@`-mentions**: Search issues by ID or text and inject compact context (ID, URL, status, description, links) into the agent prompt.
- **Many-to-many thread links**: Auto-attach issues from `@`-mentions, pasted issue URLs, or mapped git branch names, with badges in sidebar rows, chips under the thread header, and a `YouTrack` thread side tab.
- **Read-only YouTrack sidebar**: Browse issues across all instances or one instance as a list or state-grouped board using native YouTrack queries and quick presets, view proxied attachments, and launch a pre-filled thread with BB's new-thread composer.

## CLI and agent workflow

Agents and terminal users manage bindings and links with `bb youtrack status`, `bb youtrack instances`, `bb youtrack bind`, `bb youtrack attach`, `bb youtrack detach`, `bb youtrack threads`, and `bb youtrack show` (all supporting `--json`).

## Requirements

Requires at least one reachable [YouTrack](https://www.jetbrains.com/youtrack/) instance (Cloud or Server) and a YouTrack Permanent Token per instance.
