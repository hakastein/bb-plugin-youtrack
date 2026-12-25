# bb-plugin-youtrack

Multi-instance [YouTrack](https://www.jetbrains.com/youtrack/) integration for BB. Connect work and personal YouTrack servers, link issues to threads, autolink issue IDs in chat, browse issues in a read-only sidebar, and manage everything from the `bb youtrack` CLI.

## Features

- **Multi-instance configuration** — Connect any number of YouTrack Cloud or Server instances, test connectivity, and cache project codes and issue metadata in SQLite.
- **No-guessing scope resolution** — Map each BB project to a YouTrack instance and optional project short names in **Settings → YouTrack**. Unmapped and projectless threads never guess an instance; bind them explicitly via the thread dialog, `@`-mention, pasted issue URL, or `bb youtrack bind` / `bb youtrack attach`.
- **Many-to-many issue ↔ thread links** — Link multiple issues to a thread and track multiple threads per issue. Links surface in sidebar row badges, the thread header issue menu, the thread context card, and the `YouTrack` thread side tab. Issues auto-attach from `@`-mentions, pasted YouTrack URLs, and mapped git branch names (such as `feature/DEV-123-fix`).
- **Message autolinkification & inline cards** — Turns real project issue keys (`DEV-123`) in messages into interactive links with hover tooltips (`summary`, `State`, `Assignee`, optional AI summary). Click to open the issue in the thread side panel, or `Cmd/Ctrl+click` (or middle-click) to open in YouTrack. Existing links to `<baseUrl>/issue/DEV-123` get the same tooltip and click behavior; other `<a>`, `<pre>`, navigation sidebars, and editors are skipped, and never matches unrelated tokens like `UTF-8` or `HTTP-2`. Messages can also embed inline cards via `::youtrack{id="DEV-123"}`.
- **Composer `@`-mentions** — Search issues by ID or text from the composer and inject compact structured context (ID, URL, status, description, related issues) into the prompt.
- **Read-only YouTrack sidebar** — Switch between all instances or a single instance, view results as a **List** or **Board** grouped by state, search with native YouTrack query syntax, save reusable filters, inspect proxied attachments and comments, and click **Start thread** to launch a linked BB thread (its project picker starts on the project of the thread you opened the issue from, else the BB project mapped to the issue's YouTrack project) with a customizable prompt template (defaulting to `Implement {{mention}}`, where `{{mention}}` attaches a live YouTrack `@`-mention on send, plus placeholders such as `{{url}}`, `{{id}}`, `{{summary}}`, `{{description}}`, `{{state}}`, `{{assignee}}`, `{{links}}`, `{{aiSummary}}`, and `{{field:Name}}`).
- **Optional AI issue summaries** — Generate concise 2–3 sentence summaries cached in SQLite using any AI provider configured in BB. Short issues are shown directly without spawning a summary worker, and cached summaries refresh automatically when an issue or prompt changes.
- **CLI & bundled agent skill** — Full `bb youtrack` command suite with `--json` output and a bundled `youtrack-bb` skill (`skills/youtrack-bb/SKILL.md`).

## Security & privacy

- **Server-side token isolation** — YouTrack Permanent Tokens are written to a plugin-owned `0600` file (`secrets/tokens.json`) next to the plugin's SQLite database and are never returned over RPC or sent to the browser.
- **Authenticated attachment proxy** — Inline images and downloadable attachments are proxied through `/api/v1/plugins/youtrack/http/attachment` with strict origin and base-path validation (blocking SSRF and credential leaks), `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`. Non-image attachments are always served as downloads (`Content-Disposition: attachment`).
- **No implicit instance guessing** — Threads without a project mapping, explicit binding, or attached issue never fall back to a default instance.

## Installation

Install directly from Git:

```sh
bb plugin install https://github.com/hakastein/bb-plugin-youtrack
```

Or install from a local checkout:

```sh
bb plugin install .
```

### Requirements

- BB `>=0.50` (`@get-bb/plugin-sdk >=0.6.157`)
- At least one reachable YouTrack Cloud or Server instance
- A YouTrack Permanent Token (`perm:...`) for each instance (create one in YouTrack under **Profile → Account Security → Tokens**)
- Optional: a configured AI provider in BB if you enable automatic AI issue summaries

## Quick start

1. Open **Settings → YouTrack** in BB (or use the CLI below).
2. Add your YouTrack instance with its base URL and Permanent Token, then click **Add & test** to verify authentication and sync project codes.
3. Map your BB projects to the instance (optionally restricting each project to specific YouTrack project codes such as `DEV, OPS`, or use **Map unmapped** to assign all unmapped projects at once).
4. Optional: enable **AI issue summaries**, pick a provider and model, and customize the summary prompt if desired.

## Inline issue cards

Assistant or user messages can render a compact inline card on its own line:

```md
::youtrack{id="DEV-123"}
```

When a thread is not scoped to a single instance, pass the instance ID explicitly:

```md
::youtrack{id="DEV-123" instance="work"}
```

## CLI reference

All commands support `--json` for machine-readable output. Inside an active BB thread, `--thread` defaults to the current thread.

### Instances and status

```sh
bb youtrack status [--json]
bb youtrack instances [--json]
bb youtrack instance add <name> <base-url> [--id <id>] [--token-stdin] [--default] [--no-test] [--json]
bb youtrack instance remove <id> [--json]
```

Pass tokens via `--token-stdin` so they do not appear in shell history:

```sh
printf '%s' "$YOUTRACK_TOKEN" | bb youtrack instance add "Work" https://yt.example.com --token-stdin --default
```

### BB project mappings

```sh
bb youtrack map list [--json]
bb youtrack map set <bb-project-id> --instance <id> [--projects DEV,OPS] [--json]
bb youtrack map remove <bb-project-id> [--json]
bb youtrack map bulk --instance <id> [--exclude proj_a,proj_b] [--all] [--json]
```

### Thread bindings and issue links

```sh
bb youtrack bind --instance <id> [--projects DEV,OPS] [--thread <id>] [--clear] [--json]
bb youtrack attach <issue-or-url> [--instance <id>] [--thread <id>] [--primary] [--json]
bb youtrack detach <issue-or-url> [--instance <id>] [--thread <id>] [--json]
bb youtrack threads <issue-or-url> [--instance <id>] [--json]
bb youtrack show <issue-or-url> [--instance <id>] [--refresh] [--json]
```

### AI summary and Start Thread template settings

```sh
bb youtrack summary-config [--enable|--disable] [--provider <id>] [--model <id>] [--reasoning <level>] [--prompt <text>|--reset-prompt] [--json]
bb youtrack start-template [--template <text>|--reset] [--json]
```

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
```

For live reload against a local BB server:

```sh
bb plugin install .
bb plugin dev
```

### Repository layout

- `server.ts` — Thin BB backend composition root wiring RPC handlers, the `/attachment` proxy route, `@`-mention provider, `message.dispatch` hook, thread lifecycle listeners, and CLI registration.
- `app.tsx` — BB frontend plugin registration (nav panel, settings section, thread surfaces, autolink content script, `::youtrack` directive).
- `lib/` — Core domain modules:
  - `workspace.ts` — Deep YouTrack workspace module shared by RPC, CLI, mentions, and hooks.
  - `cli.ts` — Thin `bb youtrack` CLI adapter over `YouTrackWorkspace`.
  - `store.ts` — SQLite schema migrations and repository with batched reads.
  - `token-store.ts` — `0600` file-backed and in-memory Permanent Token storage adapters.
  - `summary.ts` — `IssueSummaryService` with in-flight deduplication, caching, short-issue bypass, and `SummaryRunner` seam.
  - `gateway.ts` — `ts-youtrack` HTTP adapter.
  - `resolver.ts` — Strict scope, URL, branch, and attachment-target validation helpers.
  - `rpc-contract.ts` — Zod RPC contract and cache invalidation tags.
  - `queries.ts` — Tag-invalidated React RPC query hooks.
  - `autolink.ts` & `thread-picker-bridge.ts` — DOM autolinkifier, hover tooltip controller, and thread-picker bridge.
  - `i18n.ts` — Localizable app-UI message catalog (`en`, `ru`).
  - `types.ts` — Shared Zod schemas and TypeScript types.
- `components/` — React UI split into `settings/` cards, `thread/` surfaces, `youtrack-nav-panel.tsx`, `issue-detail-view.tsx`, `start-thread-dialog.tsx`, and vendored `ui/` primitives.
- `skills/youtrack-bb/SKILL.md` — Agent skill bundled with the plugin.
- `tests/` — Vitest unit and integration tests for workspace, store, token store, summary service, resolver, gateway, server/CLI/HTTP, i18n, and DOM/React surfaces.

## License

[MIT](LICENSE)
