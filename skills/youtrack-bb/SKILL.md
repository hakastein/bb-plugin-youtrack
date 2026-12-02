---
name: youtrack-bb
description: "Configure YouTrack instances and BB project mappings, bind threads, attach/detach issues, and read issue details via `bb youtrack`."
---

# YouTrack in BB

Use `bb youtrack` to configure YouTrack instances and BB project mappings, bind threads, link issues to BB threads, and read cached/live issue details. Every command supports `--json`.

## Setup and project mapping commands

```sh
bb youtrack status [--json]
bb youtrack instances [--json]
bb youtrack instance add <name> <base-url> [--id <id>] [--token-stdin] [--default] [--no-test] [--json]
bb youtrack instance remove <id> [--json]
bb youtrack map list [--json]
bb youtrack map set <bb-project-id> --instance <id> [--projects <codes>] [--json]
bb youtrack map remove <bb-project-id> [--json]
bb youtrack map bulk --instance <id> [--exclude <id1,id2>] [--all] [--json]
bb youtrack summary-config [--enable|--disable] [--provider <id>] [--model <id>] [--reasoning <level>] [--prompt <text>|--reset-prompt] [--json]
bb youtrack start-template [--template <text>|--reset] [--json]
```

- When helping the user configure YouTrack: check `bb youtrack status --json` and `bb youtrack map list --json` first. To bind all currently unmapped BB projects to an instance in one command, run `bb youtrack map bulk --instance <id>` (pass `--exclude proj_a,proj_b` to skip specific projects, or `--all` to overwrite existing mappings).
- Permanent Tokens belong in `--token-stdin` or **Settings → YouTrack**; never echo tokens into chat or commit them.

## Thread and issue commands

```sh
bb youtrack bind --instance <id> [--projects <codes>] [--thread <id>] [--clear] [--json]
bb youtrack attach <issue-or-url> [--instance <id>] [--thread <id>] [--primary] [--json]
bb youtrack detach <issue> [--instance <id>] [--thread <id>] [--json]
bb youtrack threads <issue> [--instance <id>] [--json]
bb youtrack show <issue> [--instance <id>] [--refresh] [--json]
```

- **No guessing on unbound threads**: If the current thread has no BB project mapping and no explicit binding, `bb youtrack attach DEV-123` refuses to guess the instance. Either pass a full YouTrack URL (`https://.../issue/DEV-123`), pass `--instance <id>`, or bind the thread first with `bb youtrack bind --instance <id>`.
- Omit `--thread` inside an active BB thread to target the current thread automatically.

## Mentioning issues in assistant replies

- When the current thread or BB project has YouTrack configured, write issue IDs as **plain text without backticks** — e.g. `DEV-123`, `OPS-42`. Do **not** wrap them in inline code (`` `DEV-123` `` is intentionally skipped as `<code>` by the autolinkifier). Plain text lets BB automatically turn the ID into an interactive link with a hover tooltip and one-click side-panel preview.
- To render a rich inline issue card on its own line, emit:

```md
::youtrack{id="DEV-123"}
```
