---
name: shu-triage
description: Check the SHU tasks in hand (in a clone, those of its repository) against GitHub, the deploy tags, and every other page they link to, then recommend what to work on. Use when the user asks what to work on next.
---

# shu-triage — recommend from facts, not from the list

A task in SHU is a hand-written copy of facts that live elsewhere: a pull request,
a deploy, a reply. The copy goes stale within the hour. `triage.py`, beside this
file, reads the open, waiting, and todo tasks, looks up what a machine can, and
marks the tasks whose copy may disagree with its source or with its own log.

## Steps

1. Run `python3 <this folder>/triage.py` every time the question comes up. An
   earlier run in the same session is already stale.
   - Inside a clone of a GitHub repository it covers only the tasks with a pull
     request or an issue there, and its `scope:` line says how many it left out. Add
     `--all` when the user asks about their work as a whole; otherwise mention
     the count in your answer.
   - It stops because `shu` is missing or rejects a command: install the latest,
     `curl -fsSL https://raw.githubusercontent.com/dim0627/shu/main/scripts/install.sh | sh`.
   - The first line is `LOOKUPS FAILED`: tell the user which lookup failed. On
     that run a mark can be wrong and a task without one is unchecked.
   - `REVIEW LOOKUP FAILED`: the marks hold, but an open pull request's line may
     lack its review part. Tell the user, and read the review state of the ones
     you need with `gh pr view <n> -R <owner>/<repo>`.
2. Open the full-text file the last line names. Read the block of every marked
   task, every `waiting` task, every task without refs, and every task you might
   recommend, until you can say for each one, in one line, what work remains
   and whose move it is. For a `log-ahead` task, read its whole log
   (`shu show <id>`) first: the block holds only the last three entries.
   - An open pull request's line names who is asked to review, each
     reviewer's latest approval or change request (or else their latest
     review, so a comment after a dismissed approval shows as the comment),
     and whether the user's own review is started but not submitted.
     `you` is the user. A request to the user, or an unsubmitted review of
     theirs, makes it the user's move. So can a request to a team they are in:
     check with `gh api orgs/<owner>/teams/<slug>/memberships/<login>`.
     `<who>'s review dismissed` no longer counts: if it was the user's, a new
     review may be theirs to give. A list that ends `N more` is cut short, and
     the user may be in the rest: read it whole with `gh pr view` before you
     decide.
3. For each marked task, each task you might recommend, and each `waiting` task
   that waits on a reply, read every page it links to: the refs on its
   `not looked up:` line (Linear, Slack, Notion, and any other URL alike), its
   GitHub issues (the script reads only whether one is open), and the URLs
   written in its note, body, or whole log (`shu show <id>`: the block holds
   only the last three entries). Use your own tools (an MCP server, `gh`,
   a fetch). A ticket, a thread, or a document often holds the newest state: a
   ticket closed or reassigned, sub-issues or checklist items still unfinished,
   a reply waiting on the user.
   - A page you cannot read (no tool for it, no access): name it in your answer
     and judge the task as unchecked against it.
   - When the note, body, or log says a change is to go into code and no pull
     request on the task is merged into the default branch (a `merged … into
     <branch>` line has a base other than today's default branch: a stacked
     pull request, or one merged before the branch was renamed), check the default branch of a clone on
     the remote of the task's repository (`upstream` in a fork):
     `git fetch --no-tags <remote> <default>`, then `git log` or `grep` on
     `<remote>/<default>`, before you call that work remaining or done. Skip
     this for other tasks: it is slow.
4. Bring each task you read in step 2 up to date in SHU (the marks below say how), then
   recommend only tasks the user can start now, each with its remaining work.
   A task that waits on the user's own decision goes in your answer as theirs to decide.
   A task step 3 did not cover was not checked against its pages: keep it as it
   is unless its block alone shows a change, and say so if you change it.
   Your answer also lists every marked task: its ID, its title, its mark, and the
   change you made (`open → done`) or why you left it.

Name every task by its ID and its title, or a few words of it that say what the
work is, everywhere in the answer, also in a line that names several tasks at once
(`aoi-kitsune (double charges) / akai-tsuru (login redirect) stay open`). Never
write an ID alone: it tells the user nothing, and neither does another identifier
beside it (a ticket key, a pull request number, a work number, a file name). When
the title opens with one, take the words from what follows: for
`ABC-412 CSV export times out for large accounts`, write
`kuroi-hato (CSV export timeout)`, not `kuroi-hato (ABC-412)`.

## Marks

A mark says "check this", never "change this": a task can carry one and be right.
Issues, and pull requests closed without merging, do not count toward a mark.

| Mark | Meaning | What to decide |
|---|---|---|
| `merged` | every pull request is merged (for a `waiting` task: and none of them is in a repository with deploy tags) | Nothing left: `done`. Left but not startable now: `waiting` with a note. Left and startable: `open` |
| `started` | todo, and a pull request is open | The work began: `open`, or `waiting` with a note |
| `shipped` | waiting, every pull request is merged, and the ones in a repository with deploy tags are in a tag | The deploy wait is over. A next step tied to a time ("after tonight's peak") stays `waiting` with that time in the note; otherwise `open` |
| `blank` | open or waiting, no pull request, and no body or no log | SHU holds too little to judge by: look up its other refs first |
| `log-ahead` | the log has entries newer than the task's last update, other than this skill's own | The note, the body, and even the status may predate what the log says. Bring the note and the body up to the log; if both still hold, say so with `shu log <id> "<what you checked>" --note "<the note>"`, which updates the task. Do this before any other write to the task, such as adding a ref: any write clears the mark, whether or not the note caught up. `shu status` with the status and note the task already has writes nothing, so it does not |

## Rules

- Before a change of status, log the old one, because `shu status` keeps no history:
  `shu log <id> "status: open → waiting. <reason>. Previous note: <note>" --author shu-triage`
- A task that a loop or another skill keeps (a registered review request, for
  example) is that owner's to write. Report its mark and leave the task as it is.
- A task without refs has nothing to check it against, so it carries `blank` or
  `log-ahead` at most. Judge it from its body and log: if the work reads as
  finished, ask the user whether to close it.
- `(matched by title: add it as a ref)`: the pull request's title carries the
  task's ticket key. Add it now, `echo '{"id": "<id>", "refs": ["<owner>/<repo>#<n>"]}' | shu save`:
  a merged pull request matched only by title drops out of the search after 14 days.
- An open pull request that no task refs: add it to its task if one exists
  (`shu list --all`), otherwise create the task. One that belongs to a closed
  task: show it to the user.

## Deploy tags

`shipped` needs to know how a repository tags a deploy. Without this file the
mark never appears. `~/.config/shu-triage/config.json` (`XDG_CONFIG_HOME` moves
it; `SHU_TRIAGE_CONFIG` names another file):

```json
{ "deployTags": { "example-org/example-repo": { "clone": "~/src/example-repo", "pattern": "prod/*" } } }
```

`pattern` may hold one `*` and no `?` or `[`.

## What the script writes

Nothing in SHU. Beside `last.md` (the full text): `runs.jsonl`, one line per run,
and `backup/<time>/`, a copy of every `task.md` it read, to restore a body or
note you changed by mistake.
