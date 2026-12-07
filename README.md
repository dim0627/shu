# SHU

SHU (朱) is a local task store for humans and AI agents. It is a small CLI that keeps what you know about each piece of work — its state, its history, and the files produced along the way — as plain Markdown under `~/.shu`.

It is built for working alongside a coding agent such as Claude Code. The agent gathers information from GitHub, Linear, Slack and so on; SHU is where that understanding is written down, so it survives the session that produced it.

## Why a CLI instead of editing Markdown directly

Agents can edit files on their own. SHU sits in between to enforce a few guarantees that are easy to break by hand, especially when several agents run at once:

- **No duplicate tasks.** A task is looked up by its references (a PR, a ticket, a Slack thread, a Notion page) before a new one is created. Work that started in a conversation can have no reference yet; for it, the bundled skill has the agent check every task first, closed ones included.
- **No ID collisions.** IDs are allocated by atomically creating the task directory.
- **No malformed tasks.** Input and stored files are validated against a schema.
- **History is append-only.** There is no command that rewrites or deletes a log entry.

SHU itself never touches the network and never calls an AI. It is deterministic and works offline.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/dim0627/shu/main/scripts/install.sh | sh
```

This downloads the binary for your platform from the latest [release](https://github.com/dim0627/shu/releases), verifies its SHA-256 against the release's `checksums.txt`, and puts it at `~/.local/bin/shu`. macOS and Linux are supported, on arm64 and x64.

| Variable | Effect |
|---|---|
| `SHU_VERSION` | Install this release tag (for example `v0.1.0`) instead of the latest. |
| `SHU_INSTALL_DIR` | Install into this directory instead of `~/.local/bin`. |

### From source

Requires [Bun](https://bun.sh).

```sh
bun install
bun run build        # produces a single executable at dist/shu
cp dist/shu /usr/local/bin/   # or anywhere on your PATH
```

### Skills for coding agents

```sh
npx skills add dim0627/shu
```

The repository holds two skills, and the installer asks which to add. If you installed `shu` before `shu-triage` existed, add it with `npx skills add dim0627/shu --skill shu-triage`: `npx skills update` only updates what is already installed. `shu` tells an agent such as Claude Code when to reach for SHU and what to store in it. `shu-triage` answers "what should I work on next": it checks the tasks in hand (inside a clone, those of its repository) against GitHub (and, if you configure them, your deploy tags), and has the agent read the tickets, threads, and documents they link to, before recommending one, because a task list goes stale. It needs `python3`, `gh`, and `git`. A skill is picked up by matching its description, so it is not guaranteed to fire every time. If you want the agent to reach for SHU more reliably, also add a line about it to your own `CLAUDE.md` or `AGENTS.md`.

### Chrome extension

`browser/` holds an extension for Google Chrome that marks the toolbar icon when a task refs the page you are on: a pull request, a Linear issue, a Slack thread, a Notion page, or a URL a task holds (matched exactly, apart from a `#fragment`). Its popup shows the task's status, note, refs as links with their labels, artifacts, the last three log entries, and body, with the Markdown in the entries and the body rendered (bullets, `code`, code blocks, links, bold, and headings as a bold line). On a GitHub pull request or issue, the artifacts and log entries that name its number (`#482`) come first, so a task that holds several pull requests reads one at a time. It only reads. It needs `python3`, `shu` 0.6.0 or later, and a clone of this repository:

1. Open `chrome://extensions`, turn on Developer mode, and load `browser/chrome` with "Load unpacked"
2. Copy the extension's ID from that page, and run `sh browser/install.sh <ID>` in a shell where `shu` works

Chrome does not let an extension run programs, so the extension asks `browser/host.py`, which Chrome starts through Native Messaging, and which asks `shu`. `install.sh` registers the script for that extension only. Chrome started from the Dock gets neither your shell's `PATH` nor its `SHU_HOME`, so `install.sh` records where `shu` is and your `SHU_HOME` in `~/.config/shu/browser-host.json`; run it again after either changes. The ID stays the same while the folder does not move; after a move, load it again and rerun `install.sh`. For another Chromium browser, point `SHU_CHROME_HOSTS_DIR` at the folder where it looks for native messaging hosts.

## Quick start

```sh
# Create a task. The JSON comes from standard input.
echo '{
  "title": "Investigate double-charged payments",
  "kind": "bug",
  "refs": ["https://github.com/example-org/example-repo/pull/482"]
}' | shu save
# => created 20261001-aoi-kitsune

# Saving again with the same reference finds that task instead of creating another,
# and adds the new reference to it.
echo '{"refs": ["example-org/example-repo#482", "ABC-123"]}' | shu save
# => matched 20261001-aoi-kitsune

# Update a task by its ID.
echo '{"id": "aoi-kitsune", "body": "A retry without an idempotency key charges twice."}' | shu save
# => updated 20261001-aoi-kitsune

# Change the status of one or more tasks. The note says why, and "shu list" shows it.
shu status waiting aoi-kitsune --note "Waiting for the provider to reply"
# => waiting 20261001-aoi-kitsune

# Record what happened. The note is printed after the entry; --note replaces it.
shu log aoi-kitsune "The retry path does not set an idempotency key." --author claude
shu log aoi-kitsune "The provider will ship a fix on Friday." --note "Waiting for Friday's fix"

# Attach a file.
shu artifact aoi-kitsune ./brief.md

# Read it back, from any session.
shu list
shu show aoi-kitsune
shu find --ref ABC-123
```

## Commands

| Command | What it does |
|---|---|
| `shu list [--status <s>]... [--kind <k>]... [--all]` | List tasks, most recently updated first. Shows `open` and `waiting` by default; `--status todo` shows what is not started. |
| `shu show <id> [--log <n>]` | Show a task: metadata, body, log entries, and artifact file names. `--log <n>` shows only the last `<n>` log entries. |
| `shu save [--remove-ref <ref>]...` | Create or update a task from JSON on standard input. |
| `shu status <status> <id>... [--note <text>]` | Set the status of one or more tasks, and with `--note` their note. Nothing is changed if any `<id>` does not name a task. A note that starts with `-` is written `--note="- text"`. |
| `shu find --ref <ref>` | Look up the task that owns a reference. |
| `shu log <id> [message] [--author <name>] [--note <text>]` | Append one log entry, then print the task's note. Reads the message from standard input if omitted. `--note` also sets the note. A message that starts with `-` goes after `--` (`shu log <id> -- "- a bullet"`) or on standard input. The message is Markdown kept to `- ` bullets, `code`, and links. |
| `shu artifact <id> <file> [--name <name>] [--force]` | Copy a file into the task. Use `-` to read from standard input (requires `--name`). |
| `shu path <id>` | Print the absolute path of the task directory. |
| `shu kinds` | List the defined kinds with what each means, then any other kind in use, with the number of tasks of each. |

Every command accepts `--json`. Run `shu --help` for the full usage text, or `shu <command> --help` for one command.

### `shu save`

Input fields: `id`, `title`, `kind`, `status`, `note`, `refs`, `body`. Any other field is rejected.

The target task is chosen in this order:

1. If `id` is given, that task is updated. It is an error if it does not exist.
2. Otherwise, if any of `refs` already belongs to a task, the save matches that task: its `refs` are merged and nothing else is changed.
3. If `refs` belong to two or more different tasks, it is an error. SHU never merges tasks on its own.
4. Otherwise a new task is created. `title` and `kind` are required; `status` defaults to `open`, so pass `todo` for work that is not started.

A matched save never overwrites `title`, `kind`, `status`, `note`, or `body`, so input written to create a task cannot clobber one that already exists. The fields that differ from the stored ones are listed in `skipped`; save again with the `id` to apply them. A matched save that changes no reference and no label leaves the task untouched.

Updates by `id` are partial: only the fields you pass are changed, except that a new `status` clears the `note` unless you pass one. `refs` are added to the existing ones, never replaced. A reference can be given with a label, `{"ref": "ABC-123", "label": "Child ticket: client API"}`, which replaces its stored label (an empty one removes it); a reference given alone keeps the label it has. To remove a reference, pass `--remove-ref <ref>` together with the `id` (or another reference) of the task to remove it from.

### Task fields

| Field | Notes |
|---|---|
| `id` | Assigned by SHU. Cannot be changed. |
| `title` | One line, not empty. |
| `kind` | Free-form, one line. Pick one of the defined kinds: `review-request`, `feature`, `bug`, `alert`, `research`, `chore`, `other`. `shu kinds` prints what each means, and `save` warns when it is given any other kind. To rename the kinds suggested before (`review`, `bug-investigation`, and so on), see §6.8 of the spec. |
| `status` | `todo` (not started), `open` (in progress), `waiting` (blocked on someone else), `done`, or `dropped`. |
| `note` | One line, with no control characters, that says where the task stands: why it is in its status, such as who a `waiting` task is waiting on, or the next step of an `open` one. `shu list` shows it after the title, and `shu log` prints it after every entry. Cleared when the status changes without a new note. |
| `refs` | Normalized references, each with an optional one-line label. Each reference belongs to at most one task. With `--json`, `refs` lists the references and `ref_labels` maps each labeled one to its label. |
| `created`, `updated` | Set by SHU. |

## IDs

IDs look like `20261001-aoi-kitsune`: the local creation date followed by a random adjective and noun in romanized Japanese.

Anywhere an ID is expected you can pass just the words (`aoi-kitsune`). If the words match more than one task, SHU reports the candidates and fails.

## References

A reference points at where a task came from. One task can have several, because work tends to move — a Slack thread becomes a ticket, which becomes a PR. A task can also have none, when the work started in a conversation; add the reference to that task when a ticket or a PR appears, so the task stays one.

References are normalized when saved, so different spellings of the same thing resolve to the same task.

Most references name their page only by an ID, so a task with several of them is hard to read. Give such a reference a label that says what it is to the task, such as `Child ticket: client API` or `PR that fixes it`. Labels are stored from SHU 0.10.0, and an older `shu` cannot read a task that has one, so upgrade every `shu` that shares a store first.

| Kind | Normal form | Accepted input |
|---|---|---|
| `github` | `github:<owner>/<repo>#<number>` | PR and issue URLs, `owner/repo#482` |
| `linear` | `linear:<KEY>-<number>` | `abc-123`, Linear issue URLs |
| `slack` | `slack:<permalink>` | Slack message permalinks |
| `notion` | `notion:<page ID>` | Notion page URLs |
| `url` | `url:<URL>` | Any other `http(s)` URL |

A few details worth knowing:

- GitHub owner and repository names are lowercased.
- A Slack permalink to a reply inside a thread is normalized to the thread's parent message, so any link into the same thread finds the same task.
- Only the page ID of a Notion URL is kept, so the short link, the link with the workspace and the title, and a link with a query all find the same task.
- Input that cannot be normalized is rejected.

## Where things are stored

The root is `~/.shu`. Set `SHU_HOME` to use a different directory.

```
~/.shu/
  tasks/
    20261001-aoi-kitsune/
      task.md        # metadata (YAML front matter) and body
      log.md         # history, append-only
      artifacts/     # attached files
        brief.md
```

Everything is plain Markdown, so both people and agents can read it directly. Fields in `task.md` that SHU does not know about are preserved when the task is rewritten, along with their values and any comments.

## JSON output

With `--json`, a command prints JSON to standard output and nothing else. Field names and types are treated as a contract: fields are not removed or retyped.

| Command | Output |
|---|---|
| `list` | `{"tasks": [<task>]}` (without `body`) |
| `show` | `{"task": <task>, "log": [{"at", "author", "message"}], "artifacts": ["<file name>"]}` |
| `save` | `{"result": "created" \| "updated" \| "matched", "task": <task>, "skipped": ["<field name>"]}` |
| `status` | `{"tasks": [<task>]}` (without `body`) |
| `find` | `{"task": <task>}` |
| `log` | `{"id", "entry": {"at", "author", "message"}, "task": <task>}` (without `body`) |
| `artifact` | `{"id", "name", "path"}` |
| `path` | `{"id", "path"}` |
| `kinds` | `{"kinds": [{"kind", "count", "description"}]}` (every defined kind is listed, with a count of 0 when unused; `description` is `""` for a kind that is not defined) |
| `--help` | `{"help": "<usage text>"}` |
| `--version` | `{"version": "<version>"}` |

On failure the exit code is non-zero. With `--json` the error is also printed to standard output:

```json
{ "error": { "code": "not_found", "message": "..." } }
```

| Code | Meaning |
|---|---|
| `invalid_input` | Bad arguments, options, or input JSON |
| `invalid_ref` | The reference could not be normalized |
| `invalid_task` | A stored `task.md` does not match the schema (`error.id` is that task) |
| `not_found` | No such task |
| `ambiguous_id` | The ID words match several tasks (`error.candidates` lists them) |
| `ref_conflict` | A reference belongs to another task, or to several (`error.candidates` lists them) |
| `artifact_exists` | An artifact with that name already exists |
| `lock_timeout` | A lock could not be acquired |
| `id_exhausted` | No free ID was found |
| `internal` | Unexpected error |

## Concurrency

SHU assumes several agents may call it at the same time.

- New tasks are created with an atomic `mkdir`; on a collision the words are drawn again.
- `task.md` is written to a temporary file and renamed into place.
- Updates to a task are serialized with a per-task lock file.
- Reference checks and the save that follows run under a global lock.
- A lock left behind by a crashed process is taken over after 10 seconds, by one process at a time.
- A log entry is written with a single append.

## Development

```sh
bun install
bun test
bun run typecheck
bun run build
```

Tests always point `SHU_HOME` at a temporary directory and never touch the real `~/.shu`; the tests of `shu-triage` do the same for its state and config directories. The concurrency tests run multiple processes at once.

The full specification is in [`docs/SPEC.md`](docs/SPEC.md).

## Out of scope

The `shu` CLI deliberately does not collect data from GitHub, Linear, or Slack, and nothing in this repository calls an AI, runs as an MCP server, or serves a web UI. Gathering and understanding is the agent's job; the CLI only stores the result. The one exception is the `shu-triage` skill, which queries GitHub and your deploy tags from outside the CLI. The Chrome extension is not a web UI in that sense: it shows what `shu` prints for the page you are on, and serves nothing.

## License

[MIT](LICENSE)
