#!/usr/bin/env python3
"""Check the tasks in hand against what GitHub and the deploy tags say now.

Reads the open, waiting, and todo tasks from SHU (inside a clone of a GitHub
repository, only those with a pull request or an issue in it; --all for every one), looks up the pull requests
they point at, and prints one line per task with a mark where the task disagrees
with the outside world or with its own log. The full text of each task goes to a file.

It writes nothing to SHU. See SKILL.md for how to act on the output.
"""

import datetime
import json
import os
import re
import shutil
import subprocess
import sys

OPEN_PR_WINDOW_DAYS = 30
MERGED_PR_WINDOW_DAYS = 14
SEARCH_LIMIT = 200
REVIEW_LIMIT = 20
LOG_TAIL = 3
ACTIVE = ("open", "waiting", "todo")
AUTHOR = "shu-triage"
INSTALL = "curl -fsSL https://raw.githubusercontent.com/dim0627/shu/main/scripts/install.sh | sh"
# The same shape src/ref.ts accepts for a linear ref. \b would not do: to Python a non-ASCII letter is a word character
KEY = re.compile(r"(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*)-([0-9]+)(?![A-Za-z0-9])")
GITHUB_REF = re.compile(r"^github:([^/]+)/([^#]+)#(\d+)$")
# Also SSH over port 443 and a `github.com-<name>` host alias; an alias without github.com in it is not recognized
GITHUB_REMOTE = re.compile(r"(?:^|[@/])(?:ssh\.)?github\.com(?:-[\w.-]+)?(?::\d+)?[:/]([^/]+)/([^/]+?)(?:\.git)?/?$")


def run(args, cwd=None):
    try:
        proc = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError as e:
        # A missing program or working directory is a failed lookup like any other
        return 127, "", str(e)
    return proc.returncode, proc.stdout, proc.stderr


def shu_json(*args):
    code, out, err = run(["shu", *args, "--json"])
    if code != 0:
        sys.exit(
            f"shu-triage: `shu {' '.join(args)}` failed: {err.strip() or out.strip()}\n"
            f"If shu is missing or too old for this command, install the latest: {INSTALL}"
        )
    return json.loads(out)


def state_dir():
    base = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
    return os.environ.get("SHU_TRIAGE_STATE") or os.path.join(base, "shu-triage")


def load_config():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    path = os.environ.get("SHU_TRIAGE_CONFIG") or os.path.join(base, "shu-triage", "config.json")
    if not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        sys.exit(f"shu-triage: cannot read the config at {path}: {e}")


def current_repos():
    """The GitHub repositories of the clone the script runs in: origin, and upstream for a fork. Empty outside a clone."""
    repos = []
    for remote in ("origin", "upstream"):
        code, out, err = run(["git", "remote", "get-url", remote])
        if code == 127:
            return [], [f"git is missing, so this run covers every task instead of the clone's repository: {err.strip()}"]
        m = GITHUB_REMOTE.search(out.strip()) if code == 0 else None
        if m:
            repos.append(f"{m[1]}/{m[2]}".lower())
    return repos, []


def github_refs(task):
    found = []
    for ref in task["refs"]:
        m = GITHUB_REF.match(ref)
        if m:
            found.append((f"{m[1]}/{m[2]}", int(m[3])))
    return found


def linear_keys(task):
    return [ref.split(":", 1)[1] for ref in task["refs"] if ref.startswith("linear:")]


def title_keys(title):
    return [f"{m[1].upper()}-{int(m[2])}" for m in KEY.finditer(title)]


def search_own_prs(today):
    """Own pull requests: every open one, and the ones merged lately."""
    since = (today - datetime.timedelta(days=MERGED_PR_WINDOW_DAYS)).isoformat()
    queries = {
        "open": ["--state", "open"],
        "merged": ["--merged", "--merged-at", f">={since}"],
    }
    found, problems = {}, []
    for name, flags in queries.items():
        code, out, err = run(
            ["gh", "search", "prs", "--author", "@me", *flags, "--limit", str(SEARCH_LIMIT)]
            + ["--json", "number,title,repository,createdAt"]
        )
        if code != 0:
            problems.append(f"search for your {name} pull requests failed: {err.strip()}")
            continue
        rows = json.loads(out)
        if len(rows) >= SEARCH_LIMIT:
            problems.append(f"search for your {name} pull requests hit the limit of {SEARCH_LIMIT}; some are missing")
        for row in rows:
            # SHU stores a github ref in lowercase; GitHub answers in the repository's own case
            repo = row["repository"]["nameWithOwner"].lower()
            found[(repo, row["number"])] = {
                "repo": repo,
                "number": row["number"],
                "title": row["title"],
                "created": row["createdAt"],
                "found_as": name,
            }
    return found, problems


def fetch_states(pairs):
    """One GraphQL request for every pull request or issue. A number that cannot be read is left out."""
    if not pairs:
        return {}, []
    pairs = sorted(pairs)
    parts = []
    for i, (repo, number) in enumerate(pairs):
        owner, name = repo.split("/", 1)
        parts.append(
            f'n{i}: repository(owner: "{owner}", name: "{name}") {{'
            f" defaultBranchRef {{ name }}"
            f" issueOrPullRequest(number: {number}) {{ __typename"
            f" ... on PullRequest {{ state isDraft mergedAt baseRefName mergeCommit {{ oid }} }}"
            f" ... on Issue {{ state }} }} }}"
        )
    code, out, err = run(["gh", "api", "graphql", "-f", "query=query {" + " ".join(parts) + "}"])
    # gh exits non-zero when any alias fails, yet still prints the ones that resolved
    try:
        data = json.loads(out).get("data") or {}
    except json.JSONDecodeError:
        return {}, [f"GitHub lookup failed: {err.strip() or 'no output'}"]
    states, missing = {}, 0
    for i, pair in enumerate(pairs):
        node = data.get(f"n{i}")
        item = node and node.get("issueOrPullRequest")
        if not item:
            missing += 1
            continue
        states[pair] = {
            "type": item["__typename"],
            "state": item["state"],
            "draft": item.get("isDraft", False),
            "merged_at": item.get("mergedAt"),
            "base": item.get("baseRefName"),
            "default_branch": (node.get("defaultBranchRef") or {}).get("name"),
            "merge_commit": (item.get("mergeCommit") or {}).get("oid"),
        }
    problems = [f"GitHub lookup could not read {missing} of {len(pairs)} refs"] if missing else []
    return states, problems


def fetch_reviews(pairs):
    """Review state of the open pull requests, in a request of its own: a token without read:org fails it whole, and the states must survive that."""
    if not pairs:
        return {}, []
    pairs = sorted(pairs)
    reviews = f"nodes {{ state author {{ login }} }} totalCount"
    parts = []
    for i, (repo, number) in enumerate(pairs):
        owner, name = repo.split("/", 1)
        parts.append(
            f'r{i}: repository(owner: "{owner}", name: "{name}") {{ pullRequest(number: {number}) {{'
            f" reviewRequests(first: {REVIEW_LIMIT}) {{ totalCount nodes {{ requestedReviewer {{"
            f" ... on User {{ login }} ... on Bot {{ login }} ... on Mannequin {{ login }} ... on Team {{ slug }} }} }} }}"
            f" latestReviews(first: {REVIEW_LIMIT}) {{ {reviews} }}"
            f" latestOpinionatedReviews(first: {REVIEW_LIMIT}) {{ {reviews} }}"
            f" pendingReviews: reviews(states: PENDING, first: {REVIEW_LIMIT}) {{ nodes {{ author {{ login }} }} }} }} }}"
        )
    _, out, err = run(["gh", "api", "graphql", "-f", "query=query { viewer { login } " + " ".join(parts) + "}"])
    try:
        body = json.loads(out)
    except json.JSONDecodeError:
        return {}, [f"for every open pull request: {err.strip() or 'no output'}"]
    data = body.get("data") or {}
    viewer = (data.get("viewer") or {}).get("login")
    found = {}
    for i, pair in enumerate(pairs):
        item = (data.get(f"r{i}") or {}).get("pullRequest")
        if item:
            found[pair] = review_state(item, viewer)
    # Without read:org the answer is errors alone; a field the token may not read is null beside an error.
    # Either would otherwise read as "no reviews"
    errors = body.get("errors") or []
    if errors or len(found) < len(pairs) or not viewer:
        reason = errors[0].get("message", "unknown error") if errors else err.strip() or "incomplete answer"
        missing = len(pairs) - len(found)
        if not found:
            scope = "every open pull request"
        elif missing:
            scope = f"{missing} of {len(pairs)} open pull requests"
        else:
            scope = "some open pull requests"
        return found, [f"for {scope}: {reason}"]
    return found, []


def review_state(item, viewer):
    """Who is asked to review, each reviewer's latest approval or change request (else their latest review), and whether the user's own review is started but not submitted."""

    def name(login):
        return "you" if login and login == viewer else (login or "ghost")

    def more(field, shown):
        extra = (item.get(field) or {}).get("totalCount", 0) - shown
        return [f"{extra} more"] if extra > 0 else []

    request_nodes = (item.get("reviewRequests") or {}).get("nodes") or []
    requested = []
    for node in request_nodes:
        who = node.get("requestedReviewer") or {}
        # An enterprise team, or a reviewer the token may not see, comes back empty
        requested.append(name(who["login"]) if who.get("login") else f"team {who['slug']}" if who.get("slug") else "someone")
    requested += more("reviewRequests", len(request_nodes))

    # latestReviews holds a reply made after an approval as "commented", and can leave an approver out;
    # the opinionated list keeps the approval
    latest = (item.get("latestReviews") or {}).get("nodes") or []
    opinion = {
        (node.get("author") or {}).get("login"): node["state"]
        for node in (item.get("latestOpinionatedReviews") or {}).get("nodes") or []
    }
    order = [(node.get("author") or {}).get("login") for node in latest]
    order += [login for login in opinion if login not in order]
    states = {(node.get("author") or {}).get("login"): node["state"] for node in latest}
    reviews = []
    for login in order:
        state = opinion.get(login) or states[login]
        if state == "DISMISSED":
            reviews.append("your review dismissed" if name(login) == "you" else f"{name(login)}'s review dismissed")
        else:
            reviews.append(f"{name(login)} {state.lower().replace('_', ' ')}")
    # A name taken from the opinionated list may be one latestReviews cut off, so count what is shown
    reviews += more("latestReviews", len(order))

    # GitHub shows a pending review to its author only
    pending = any(
        (node.get("author") or {}).get("login") == viewer
        for node in (item.get("pendingReviews") or {}).get("nodes") or []
    )
    return {"requested": requested, "reviews": reviews, "pending": pending}


def describe_review(review):
    parts = []
    if review["requested"]:
        parts.append(f"review requested from {', '.join(review['requested'])}")
    if review["reviews"]:
        parts.append(f"reviews: {', '.join(review['reviews'])}")
    if review["pending"]:
        parts.append("your review is started but not submitted")
    return "".join(f"; {part}" for part in parts)


def deploy_tags(config, states):
    """For repositories with a configured deploy tag pattern, the oldest tag that holds each merged pull request."""
    shipped, problems = {}, []
    for repo, entry in (config.get("deployTags") or {}).items():
        repo = repo.lower()
        merged = [(pair, s) for pair, s in states.items() if pair[0] == repo and s["state"] == "MERGED"]
        if not merged:
            continue
        clone, pattern = entry.get("clone"), entry.get("pattern")
        if not clone or not pattern:
            problems.append(f"deployTags for {repo} needs both `clone` and `pattern`")
            continue
        # The pattern is also a fetch refspec, which allows a single `*` and no other wildcard
        if pattern.count("*") > 1 or any(c in pattern for c in "?["):
            problems.append(f"deployTags pattern {pattern} for {repo} may hold one `*` and no `?` or `[`")
            continue
        clone = os.path.expanduser(clone)
        # Only the deploy tags: a plain `fetch --tags` also moves origin/* for every worktree of the clone
        code, _, err = run(
            ["git", "fetch", "--quiet", "--no-tags", "--no-prune", "origin", f"+refs/tags/{pattern}:refs/tags/{pattern}"],
            cwd=clone,
        )
        if code != 0:
            reason = err.strip().splitlines()[-1] if err.strip() else "unknown error"
            problems.append(f"could not fetch {pattern} tags of {repo}: {reason}")
            continue
        for pair, s in merged:
            if s["base"] != s["default_branch"] or not s["merge_commit"]:
                continue
            # After the fetch, a commit the clone lacks is in no deploy tag: that is "not shipped", not a failure
            code, _, _ = run(["git", "cat-file", "-e", f"{s['merge_commit']}^{{commit}}"], cwd=clone)
            if code != 0:
                continue
            # creatordate, because the default order is by name, where prod/10 comes before prod/9
            code, out, err = run(
                ["git", "tag", "--sort=creatordate", "--contains", s["merge_commit"], pattern], cwd=clone
            )
            if code != 0:
                reason = err.strip().splitlines()[-1] if err.strip() else "unknown error"
                problems.append(f"could not check the deploy tags of {pair[0]}#{pair[1]}: {reason}")
                continue
            tags = out.split()
            if tags:
                shipped[pair] = tags[0]
    return shipped, problems


def describe_pr(pair, state, review, shipped, deploy_repos, via_title):
    repo, number = pair
    label = f"{repo}#{number}"
    if state is None:
        text = "state unknown"
    elif state["type"] == "Issue":
        text = f"issue {state['state'].lower()}"
    elif state["state"] == "MERGED":
        text = "merged" + (f" {state['merged_at'][:10]}" if state["merged_at"] else "")
        # A stacked pull request merged into its parent; also one merged before the default branch was renamed
        if state["default_branch"] and state["base"] != state["default_branch"]:
            text += f" into {state['base']}"
        if pair in shipped:
            text += f", shipped in {shipped[pair]}"
        elif repo in deploy_repos:
            text += ", not confirmed shipped"
    elif state["state"] == "CLOSED":
        text = "closed without merging"
    else:
        text = "open" + (" draft" if state["draft"] else "") + (describe_review(review) if review else "")
    return f"{label} {text}" + (" (matched by title: add it as a ref)" if via_title else "")


def parse_time(text):
    # Before Python 3.11, fromisoformat takes only 3 or 6 fraction digits; SHU accepts any, and compares whole seconds
    return datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", text.replace("Z", "+00:00")))


def newer_than_task(task, entries):
    """Entries written after task.md was: `shu log` alone leaves task.md, and so the note and the body, as they were."""
    updated = parse_time(task["updated"])
    return [entry for entry in entries if parse_time(entry["at"]) > updated]


def marks_for(task, prs, states, shipped, deploy_repos, has_own_log, log_ahead):
    known = [states.get(pair) for pair in prs]
    unread = any(s is None for s in known)
    pulls = [(pair, s) for pair, s in zip(prs, known) if s and s["type"] == "PullRequest"]
    # A pull request closed without merging was abandoned: it neither blocks nor counts
    live = [(pair, s) for pair, s in pulls if s["state"] != "CLOSED"]
    all_merged = bool(live) and not unread and all(s["state"] == "MERGED" for _, s in live)
    deployable = [pair for pair, _ in live if pair[0] in deploy_repos]

    marks = []
    if task["status"] in ("open", "todo") and all_merged:
        marks.append("merged")
    elif task["status"] == "todo" and any(s["state"] == "OPEN" for _, s in live):
        marks.append("started")
    elif task["status"] == "waiting" and all_merged:
        if not deployable:
            marks.append("merged")
        elif all(pair in shipped for pair in deployable):
            marks.append("shipped")
    # With an unread ref the task may well have a pull request
    if task["status"] in ("open", "waiting") and not pulls and not unread and (task["body"].strip() == "" or not has_own_log):
        marks.append("blank")
    if log_ahead:
        marks.append("log-ahead")
    return marks


def main():
    args = sys.argv[1:]
    if args not in ([], ["--all"]):
        sys.exit("usage: triage.py [--all]")
    repos, problems = ([], []) if args else current_repos()
    now = datetime.datetime.now().astimezone()
    config = load_config()
    deploy_repos = {name.lower() for name in (config.get("deployTags") or {})}

    listed = shu_json("list", *sum((["--status", s] for s in ACTIVE), []))["tasks"]
    everything = shu_json("list", "--all")["tasks"]

    ref_owner = {}
    key_owner = {}
    for task in everything:
        for pair in github_refs(task):
            ref_owner[pair] = task
        for key in linear_keys(task):
            key_owner[key] = task

    own, more = search_own_prs(now.date())
    problems += more

    # A pull request that no task refs joins a task when its title carries that task's ticket key.
    # Matching runs over every repository: a task in scope keeps its pull requests elsewhere, or its marks would change with the directory
    title_matched = {}  # task id -> [pair]
    closed_with_open_pr = []
    unmatched_open, older_open, unmatched_merged = [], 0, 0
    for pair, pr in own.items():
        is_open = pr["found_as"] == "open"
        listed_here = not repos or pair[0] in repos
        owner = ref_owner.get(pair)
        if owner:
            if is_open and owner["status"] not in ACTIVE and listed_here:
                closed_with_open_pr.append((pr, owner))
            continue
        owners = [key_owner[k] for k in title_keys(pr["title"]) if k in key_owner]
        # A review-request task holds someone else's pull requests, so it never takes one of the user's own
        target = next((t for t in owners if t["status"] in ACTIVE and t["kind"] != "review-request"), None)
        closed = next((t for t in owners if t["status"] not in ACTIVE), None)
        if target:
            title_matched.setdefault(target["id"], []).append(pair)
        elif not listed_here:
            continue
        elif is_open and closed:
            closed_with_open_pr.append((pr, closed))
        elif is_open:
            created = parse_time(pr["created"])
            if (now - created).days <= OPEN_PR_WINDOW_DAYS:
                unmatched_open.append(pr)
            else:
                older_open += 1
        elif not owners:
            unmatched_merged += 1

    task_prs = {task["id"]: github_refs(task) + title_matched.get(task["id"], []) for task in listed}
    scoped = [t for t in listed if not repos or any(pair[0] in repos for pair in task_prs[t["id"]])]
    left_out = len(listed) - len(scoped)
    active = [shu_json("show", t["id"]) for t in scoped]
    wanted = {pair for t in scoped for pair in task_prs[t["id"]]}

    states, more = fetch_states(wanted)
    problems += more
    reviews, review_problems = fetch_reviews(
        {pair for pair, s in states.items() if s["type"] == "PullRequest" and s["state"] == "OPEN"}
    )
    shipped, more = deploy_tags(config, states)
    problems += more

    out_dir = state_dir()
    backup_dir = os.path.join(out_dir, "backup", now.strftime("%Y%m%dT%H%M%S"))
    os.makedirs(backup_dir, exist_ok=True)

    lines, blocks, marked, no_backup = [], [], {}, []
    for detail in active:
        task, log = detail["task"], detail["log"]
        prs = task_prs[task["id"]]
        matched = set(title_matched.get(task["id"], []))
        others = [entry for entry in log if entry["author"] != AUTHOR]
        ahead = newer_than_task(task, others)
        marks = marks_for(task, prs, states, shipped, deploy_repos, bool(others), bool(ahead))
        for mark in marks:
            marked.setdefault(mark, []).append(task["id"])
        pr_texts = [describe_pr(pair, states.get(pair), reviews.get(pair), shipped, deploy_repos, pair in matched) for pair in prs]
        other_refs = [ref for ref in task["refs"] if not ref.startswith("github:")]

        try:
            source = os.path.join(shu_json("path", task["id"])["path"], "task.md")
            shutil.copyfile(source, os.path.join(backup_dir, f"{task['id']}.md"))
        except OSError:
            no_backup.append(task["id"])

        mark_text = ",".join(marks) if marks else "-"
        line = f"{task['id']}  {task['status']:<7}  {task['kind']}  [{mark_text}]  {task['title']}"
        if task.get("note"):
            line += f"  ({task['note']})"
        lines.append(line)
        for text in pr_texts:
            lines.append(f"    {text}")
        if other_refs:
            lines.append(f"    not looked up: {' '.join(other_refs)}")

        block = [f"## {task['id']}  {task['title']}", f"status: {task['status']}  kind: {task['kind']}  marks: {mark_text}"]
        if task.get("note"):
            block.append(f"note: {task['note']}")
        block.append(f"updated: {task['updated']}")
        block += [f"pr: {text}" for text in pr_texts]
        block += [f"not looked up: {ref}" for ref in other_refs]
        block += ["", task["body"].strip() or "(no body)", ""]
        if ahead:
            block.append(
                f"log-ahead: {len(ahead)} of {len(others)} log entries (not counting {AUTHOR}'s) are newer than updated;"
                f" read them all: shu show {task['id']}"
            )
        if log:
            block.append(f"### Last {min(LOG_TAIL, len(log))} of {len(log)} log entries")
            for entry in log[-LOG_TAIL:]:
                block += [f"#### {entry['at']} {entry['author']}", entry["message"].strip(), ""]
        else:
            block.append("(no log)")
        blocks.append("\n".join(block))

    full_path = os.path.join(out_dir, "last.md")
    with open(full_path, "w", encoding="utf-8") as f:
        f.write(f"# shu-triage {now.isoformat(timespec='seconds')}\n\n" + "\n\n".join(blocks) + "\n")

    counts = {}
    for detail in active:
        counts[detail["task"]["status"]] = counts.get(detail["task"]["status"], 0) + 1
    with open(os.path.join(out_dir, "runs.jsonl"), "a", encoding="utf-8") as f:
        record = {
            "at": now.isoformat(timespec="seconds"),
            "repositories": repos,
            "leftOut": left_out,
            "counts": counts,
            "marks": marked,
            "unmatchedOpenPullRequests": len(unmatched_open),
            "problems": len(problems),
            "reviewProblems": len(review_problems),
        }
        f.write(json.dumps(record, ensure_ascii=False) + "\n")

    # First, so that a reader who stops at the first line still learns the marks below cannot be trusted
    if problems:
        print("LOOKUPS FAILED, so a mark below, or the lack of one, may be wrong:")
        for problem in problems:
            print(f"  - {problem}")
    # Review state feeds no mark, so its failure gets a heading that does not cast doubt on them
    if review_problems:
        print("REVIEW LOOKUP FAILED, so a pull request line may lack who reviews it (marks are unaffected):")
        for problem in review_problems:
            print(f"  - {problem}")
    if not problems and not review_problems:
        print("lookups: all succeeded")
    for task_id in no_backup:
        print(f"WARNING: no backup of {task_id}: its task.md could not be copied")
    print(f"now: {now.strftime('%Y-%m-%d %H:%M %Z')}")
    if repos:
        print(
            f"scope: tasks with a pull request or an issue in {', '.join(repos)}, by a ref or a title;"
            f" {left_out} other tasks in hand left out (--all for every task)"
        )
    else:
        print("scope: every task in hand")
    print()
    print("\n".join(lines) or "no tasks in scope")
    if unmatched_open:
        print(f"\nOpen pull requests of yours from the last {OPEN_PR_WINDOW_DAYS} days that no task refs:")
        for pr in unmatched_open:
            print(f"  {pr['repo']}#{pr['number']}  {pr['title']}")
    if closed_with_open_pr:
        print("\nOpen pull requests of yours that belong to a closed task:")
        for pr, task in closed_with_open_pr:
            print(f"  {pr['repo']}#{pr['number']}  {pr['title']}  -> {task['id']} {task['title']} ({task['status']})")
    if older_open:
        print(f"\n{older_open} older open pull requests of yours belong to no task (not listed).")
    if unmatched_merged:
        print(
            f"\n{unmatched_merged} pull requests of yours merged in the last {MERGED_PR_WINDOW_DAYS} days"
            " belong to no task (not listed)."
        )
    print(f"\nfull text of every task: {full_path}")


if __name__ == "__main__":
    main()
