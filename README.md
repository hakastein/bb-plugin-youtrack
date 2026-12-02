# bb-plugin-youtrack

Multi-instance [YouTrack](https://www.jetbrains.com/youtrack/) integration for BB.

## Features

- **Multi-instance configuration** — connect work and personal YouTrack instances; Permanent Tokens are stored strictly in BB's server-side secret storage and never sent to the browser.
- **No-guessing scope resolution** — map BB projects to `(instanceId, projectShortNames[])` in **Settings → YouTrack**. Unmapped and projectless threads never guess an instance; bind them explicitly via UI, `@`-mention, full issue URL, or `bb youtrack bind` / `bb youtrack attach`.
- **Many-to-many task ↔ thread links** — SQLite-backed links surfaced through BB's native slots (`experimental_threadRowMetadata`, `experimental_threadHeaderRow`, `experimental_threadContextCardRow`, and the `YouTrack` side tab). Auto-attaches on `@`-mention, pasted YouTrack URL, and mapped git branch names (`DEV-123-...`).
- **Message autolinkification** — turns real project issue IDs (`DEV-123`) into interactive links with hover tooltips (`summary`, `State`, `Assignee`), click-to-open in the thread side panel, and `Cmd/Ctrl+click` to open in YouTrack. Skips `<a>`, `<code>`, `<pre>`, and editors, and never matches `UTF-8` or `HTTP-2`. Also supports `::youtrack{id="DEV-123"}`.
- **Composer `@`-mentions** — search YouTrack issues and attach compact structured context (ID, URL, summary, metadata, description, related issues) at send time.
- **Read-only YouTrack sidebar panel** — switch between all or a single instance, view as a **List** or **Board grouped by State**, search with native YouTrack query syntax and quick presets, inspect proxied attachments and comments, and click **Начать тред** to launch a new BB thread linked to the issue.
- **CLI & Agent Skill** — full `bb youtrack` CLI with `--json` and bundled `skills/youtrack-bb/SKILL.md`.

## Install

```sh
bb plugin install https://github.com/hakastein/bb-plugin-youtrack
```

Or from a local checkout:

```sh
bb plugin install .
```

## CLI

```sh
bb youtrack status [--json]
bb youtrack instances [--json]
bb youtrack instance add <name> <base-url> [--id <id>] [--token-stdin] [--default] [--json]
bb youtrack instance remove <id> [--json]
bb youtrack map list [--json]
bb youtrack map set <bb-project-id> --instance <id> [--projects DEV,OPS] [--json]
bb youtrack map remove <bb-project-id> [--json]
bb youtrack map bulk --instance <id> [--exclude <id1,id2>] [--all] [--json]
bb youtrack bind --instance <id> [--projects DEV,OPS] [--thread <id>] [--clear] [--json]
bb youtrack attach <issue-or-url> [--instance <id>] [--thread <id>] [--primary] [--json]
bb youtrack detach <issue> [--instance <id>] [--thread <id>] [--json]
bb youtrack threads <issue> [--instance <id>] [--json]
bb youtrack show <issue> [--instance <id>] [--refresh] [--json]
```

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
```

## License

MIT
