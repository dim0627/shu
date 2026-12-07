import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import * as commands from "../src/commands";
import { isDefinedKind, KINDS } from "../src/commands";
import { formatKinds } from "../src/format";
import { idWords } from "../src/id";
import { STATUSES } from "../src/task";
import { cleanupHomes, create, shu, shuJson, tempHome, testCtx } from "./helpers";

// Every test here starts bun subprocesses; the 5s default is too tight on a loaded machine
setDefaultTimeout(30_000);

afterEach(cleanupHomes);

const SKILLS = join(import.meta.dir, "../skills");

const TASK_KEYS = ["id", "title", "kind", "status", "note", "refs", "ref_labels", "created", "updated"];
const DETAIL_KEYS = [...TASK_KEYS, "body"];

describe("--json output shape (the contract)", () => {
  test("save", async () => {
    const home = tempHome();
    const { exitCode, stderr, json } = await shuJson(
      home,
      ["save"],
      JSON.stringify({ title: "Investigate", kind: "bug", refs: ["abc-123"], body: "Summary" }),
    );
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(Object.keys(json)).toEqual(["result", "task", "skipped"]);
    expect(json.result).toBe("created");
    expect(json.skipped).toEqual([]);
    expect(Object.keys(json.task)).toEqual(DETAIL_KEYS);
    expect(json.task).toMatchObject({
      title: "Investigate",
      kind: "bug",
      status: "open",
      refs: ["linear:ABC-123"],
      body: "Summary",
    });
  });

  test("list", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, json } = await shuJson(home, ["list"]);
    expect(exitCode).toBe(0);
    expect(Object.keys(json)).toEqual(["tasks"]);
    expect(Object.keys(json.tasks[0])).toEqual(TASK_KEYS);
    expect(json.tasks[0]).toMatchObject({ id, title: "t", kind: "ticket", status: "open", refs: [] });
  });

  test("list returns a tasks array even when empty", async () => {
    const { exitCode, json } = await shuJson(tempHome(), ["list"]);
    expect(exitCode).toBe(0);
    expect(json).toEqual({ tasks: [] });
  });

  test("show", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", body: "Summary" });
    await shu(home, ["log", id, "looked into it", "--author", "claude"]);
    await shu(home, ["artifact", id, "-", "--name", "brief.md"], "# brief\n");

    const { exitCode, json } = await shuJson(home, ["show", id]);

    expect(exitCode).toBe(0);
    expect(Object.keys(json)).toEqual(["task", "log", "log_total", "artifacts"]);
    expect(Object.keys(json.task)).toEqual(DETAIL_KEYS);
    expect(json.log).toEqual([{ at: expect.any(String), author: "claude", message: "looked into it" }]);
    expect(json.artifacts).toEqual(["brief.md"]);
  });

  test("status", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", body: "Summary" });
    const { exitCode, stderr, json } = await shuJson(home, ["status", "done", id]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(Object.keys(json)).toEqual(["tasks"]);
    expect(Object.keys(json.tasks[0])).toEqual(TASK_KEYS);
    expect(json.tasks[0]).toMatchObject({ id, title: "t", kind: "ticket", status: "done", refs: [] });
  });

  test("find", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", refs: ["abc-123"] });
    const { exitCode, json } = await shuJson(home, ["find", "--ref", "ABC-123"]);
    expect(exitCode).toBe(0);
    expect(Object.keys(json)).toEqual(["task"]);
    expect(Object.keys(json.task)).toEqual(DETAIL_KEYS);
    expect(json.task.id).toBe(id);
  });

  test("log", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, json } = await shuJson(home, ["log", id, "looked into it"]);
    expect(exitCode).toBe(0);
    expect(Object.keys(json)).toEqual(["id", "entry", "task"]);
    expect(json.entry).toEqual({ at: expect.any(String), author: "unknown", message: "looked into it" });
    expect(Object.keys(json.task)).toEqual(TASK_KEYS);
    expect(json.id).toBe(id);
    expect(json.task).toMatchObject({ id, note: "" });
    const noted = (await shuJson(home, ["log", id, "found it", "--note", "Next: the fix"])).json;
    expect(noted.task).toMatchObject({ id, note: "Next: the fix", updated: noted.entry.at });
  });

  test("artifact", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, json } = await shuJson(home, ["artifact", id, "-", "--name", "brief.md"], "# brief\n");
    expect(exitCode).toBe(0);
    expect(json).toEqual({ id, name: "brief.md", path: join(home, "tasks", id, "artifacts", "brief.md") });
  });

  test("path", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, json } = await shuJson(home, ["path", id]);
    expect(exitCode).toBe(0);
    expect(json).toEqual({ id, path: join(home, "tasks", id) });
  });

  test("kinds", async () => {
    const home = tempHome();
    await create(home, { title: "t", kind: "ticket" });
    const { exitCode, stderr, json } = await shuJson(home, ["kinds"]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(json.kinds.at(-1)).toEqual({ kind: "ticket", count: 1, description: "" });
    for (const entry of json.kinds) {
      expect(Object.keys(entry)).toEqual(["kind", "count", "description"]);
      expect(entry).toEqual({ kind: expect.any(String), count: expect.any(Number), description: expect.any(String) });
    }
  });

  test("kinds lists the defined kinds even when the store is empty", async () => {
    const { exitCode, json } = await shuJson(tempHome(), ["kinds"]);
    expect(exitCode).toBe(0);
    expect(json).toEqual({ kinds: KINDS.map(({ kind, description }) => ({ kind, count: 0, description })) });
  });

  test("--help and --version", async () => {
    const home = tempHome();
    const help = await shuJson(home, ["--help"]);
    expect(help.exitCode).toBe(0);
    expect(Object.keys(help.json)).toEqual(["help"]);
    expect(help.json.help).toContain("shu save");
    expect((await shuJson(home, [])).json).toEqual(help.json);

    const version = await shuJson(home, ["--version"]);
    expect(version.exitCode).toBe(0);
    expect(version.json).toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
  });
});

describe("errors", () => {
  test("with --json, only the error goes to stdout and the exit code is non-zero", async () => {
    const { exitCode, stdout, stderr } = await shu(tempHome(), ["show", "aoi-kitsune", "--json"]);
    expect(exitCode).toBe(1);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ error: { code: "not_found", message: expect.any(String) } });
  });

  test("without --json, the error goes to stderr and stdout stays empty", async () => {
    const { exitCode, stdout, stderr } = await shu(tempHome(), ["show", "aoi-kitsune"]);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toStartWith("shu: ");
  });

  test("invalid_task names the broken task in error.id", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    writeFileSync(join(home, "tasks", id, "task.md"), "broken\n");
    const { exitCode, json } = await shuJson(home, ["list"]);
    expect(exitCode).toBe(1);
    expect(json).toEqual({ error: { code: "invalid_task", message: expect.any(String), id } });
  });

  test("ambiguous_id and ref_conflict list the tasks in error.candidates", async () => {
    const home = tempHome();
    const a = await create(home, { title: "a", kind: "ticket", refs: ["abc-1"] });
    const b = await create(home, { title: "b", kind: "ticket", refs: ["abc-2"] });
    const { exitCode, json } = await shuJson(home, ["save"], '{"refs":["abc-1","abc-2"]}');
    expect(exitCode).toBe(1);
    expect(json).toEqual({
      error: { code: "ref_conflict", message: expect.any(String), candidates: [a, b].sort() },
    });
  });

  test("find exits non-zero with not_found when nothing matches", async () => {
    const home = tempHome();
    await create(home, { title: "t", kind: "ticket", refs: ["abc-123"] });
    const { exitCode, json } = await shuJson(home, ["find", "--ref", "abc-124"]);
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe("not_found");
  });

  test.each([
    ["unknown command", ["frobnicate"], undefined, "invalid_input"],
    ["a command named like an Object.prototype key", ["constructor", "aoi-kitsune"], undefined, "invalid_input"],
    ["another Object.prototype key", ["__proto__", "aoi-kitsune"], undefined, "invalid_input"],
    ["--remove-ref with no task to remove from", ["save", "--remove-ref", "abc-1"], '{"title":"t","kind":"ticket"}', "invalid_input"],
    ["unknown option", ["list", "--frobnicate"], undefined, "invalid_input"],
    ["an option of another command", ["list", "--force"], undefined, "invalid_input"],
    ["too few arguments", ["show"], undefined, "invalid_input"],
    ["too many arguments", ["path", "aoi-kitsune", "extra"], undefined, "invalid_input"],
    ["find without --ref", ["find"], undefined, "invalid_input"],
    ["filtering by an invalid status", ["list", "--status", "active"], undefined, "invalid_input"],
    ["--all together with --status", ["list", "--all", "--status", "open"], undefined, "invalid_input"],
    ["save input that is not JSON", ["save"], "hello", "invalid_input"],
    ["save with an invalid ref", ["save"], '{"title":"t","kind":"ticket","refs":["???"]}', "invalid_ref"],
  ])("%s", async (_, args, stdin, code) => {
    const { exitCode, json } = await shuJson(tempHome(), args, stdin);
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe(code);
  });
});

describe("argument parsing", () => {
  test("options may come before the command, with or without a value", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", status: "done", refs: ["abc-1"] });
    expect((await shuJson(home, ["--status", "done", "list"])).json.tasks.map((t: { id: string }) => t.id)).toEqual([id]);
    expect((await shu(home, ["--json", "--ref", "abc-1", "find"])).exitCode).toBe(0);
    expect((await shu(home, ["--author", "claude", "log", id, "note"])).exitCode).toBe(0);
    expect((await shuJson(home, ["show", id])).json.log[0].author).toBe("claude");
  });

  test("--json after -- is a positional, not the option", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, stdout } = await shu(home, ["log", id, "--", "--json"]);
    expect(exitCode).toBe(0);
    expect(stdout).toStartWith(`logged ${id}\n`);
    expect((await shuJson(home, ["show", id])).json.log[0].message).toBe("--json");
  });

  test("a message that starts with - goes after --", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    expect((await shuJson(home, ["log", id, "- a bullet"])).json.error.code).toBe("invalid_input");
    expect((await shu(home, ["log", id, "--author", "claude", "--", "- a bullet"])).exitCode).toBe(0);
    expect((await shuJson(home, ["show", id])).json.log).toEqual([
      { at: expect.any(String), author: "claude", message: "- a bullet" },
    ]);
  });
});

describe("list", () => {
  async function setup() {
    const home = tempHome();
    let minute = 0;
    const ctx = { home, now: () => new Date(2026, 9, 1, 12, minute++, 0), random: Math.random };
    const save = (input: Record<string, unknown>) => commands.save(ctx, JSON.stringify(input)).task.id;
    const ids = {
      review: save({ title: "A review", kind: "review" }),
      waiting: save({ title: "Waiting for a reply", kind: "pr-followup", status: "waiting" }),
      done: save({ title: "Finished", kind: "review", status: "done" }),
      dropped: save({ title: "Abandoned", kind: "ticket", status: "dropped" }),
      ticket: save({ title: "A ticket", kind: "ticket" }),
      todo: save({ title: "Not started", kind: "ticket", status: "todo" }),
    };
    const listed = async (...args: string[]) =>
      (await shuJson(home, ["list", ...args])).json.tasks.map((task: { id: string }) => task.id);
    return { home, ids, save, listed };
  }

  test("shows only open / waiting by default, most recently updated first", async () => {
    const { ids, listed } = await setup();
    expect(await listed()).toEqual([ids.ticket, ids.waiting, ids.review]);
  });

  test("an updated task moves to the top", async () => {
    const { ids, save, listed } = await setup();
    save({ id: ids.review, title: "A review (updated)" });
    expect(await listed()).toEqual([ids.review, ids.ticket, ids.waiting]);
  });

  test("--status can be repeated", async () => {
    const { ids, listed } = await setup();
    expect(await listed("--status", "done")).toEqual([ids.done]);
    expect(await listed("--status", "done", "--status", "dropped")).toEqual([ids.dropped, ids.done]);
  });

  test("a todo task is listed only when asked for, however recently it was saved", async () => {
    const { ids, save, listed } = await setup();
    const fresh = save({ title: "Just added", kind: "ticket", status: "todo" });
    expect(await listed()).toEqual([ids.ticket, ids.waiting, ids.review]);
    expect(await listed("--status", "todo")).toEqual([fresh, ids.todo]);
  });

  test("an empty default list says how many todo tasks it leaves out", async () => {
    const home = tempHome();
    expect((await shu(home, ["list"])).stdout).toBe("No tasks\n");
    await create(home, { title: "Later", kind: "ticket", status: "todo" });
    expect((await shu(home, ["list"])).stdout).toBe("No open or waiting tasks (1 todo: shu list --status todo)\n");
    expect((await shu(home, ["list", "--kind", "review"])).stdout).toBe("No tasks\n");
    expect((await shu(home, ["list", "--status", "done"])).stdout).toBe("No tasks\n");
    expect((await shuJson(home, ["list"])).json).toEqual({ tasks: [] });
  });

  test("--kind can be repeated and combines with the status filter", async () => {
    const { ids, listed } = await setup();
    expect(await listed("--kind", "review")).toEqual([ids.review]);
    expect(await listed("--kind", "review", "--kind", "ticket")).toEqual([ids.ticket, ids.review]);
    expect(await listed("--kind", "review", "--all")).toEqual([ids.done, ids.review]);
  });

  test("--all includes every status", async () => {
    const { ids, listed } = await setup();
    expect(await listed("--all")).toEqual([ids.todo, ids.ticket, ids.dropped, ids.done, ids.waiting, ids.review]);
  });

  test("the human-readable output is one task per line", async () => {
    const { home, ids } = await setup();
    const { stdout } = await shu(home, ["list"]);
    const lines = stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toStartWith(ids.ticket);
    expect(lines[0]).toEndWith("A ticket");
  });
});

describe("status", () => {
  test("needs a status and at least one ID", async () => {
    const home = tempHome();
    for (const args of [["status"], ["status", "done"]]) {
      const { exitCode, json } = await shuJson(home, args);
      expect(exitCode).toBe(1);
      expect(json.error.code).toBe("invalid_input");
    }
  });

  test("--note sets the note, and list and show print it", async () => {
    const home = tempHome();
    const id = await create(home, { title: "A review", kind: "review" });
    const plain = await create(home, { title: "No note", kind: "review" });

    const { exitCode, json } = await shuJson(home, ["status", "waiting", id, "--note", "Waiting for the author"]);
    expect(exitCode).toBe(0);
    expect(json.tasks[0]).toMatchObject({ id, status: "waiting", note: "Waiting for the author" });

    const lines = (await shu(home, ["list"])).stdout.trimEnd().split("\n");
    expect(lines.find((line) => line.startsWith(id))).toEndWith("A review  (Waiting for the author)");
    expect(lines.find((line) => line.startsWith(plain))).toEndWith("No note");
    expect((await shu(home, ["show", id])).stdout).toContain("\nnote: Waiting for the author\n");
    expect((await shu(home, ["show", plain])).stdout).not.toContain("note:");
  });

  test("--note can be given only once, and a note that starts with - is written --note=", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "review" });

    const twice = await shuJson(home, ["status", "waiting", id, "--note", "a", "--note", "b"]);
    expect(twice.exitCode).toBe(1);
    expect(twice.json.error.code).toBe("invalid_input");
    expect((await shuJson(home, ["show", id])).json.task).toMatchObject({ status: "open", note: "" });

    const dash = await shuJson(home, ["status", "waiting", id, "--note=- ask the author"]);
    expect(dash.exitCode).toBe(0);
    expect(dash.json.tasks[0].note).toBe("- ask the author");
  });

  test("the human-readable output is the status and the ID, one task per line", async () => {
    const home = tempHome();
    const a = await create(home, { title: "a", kind: "review" });
    const b = await create(home, { title: "b", kind: "review" });
    const { exitCode, stdout } = await shu(home, ["status", "done", a, b]);
    expect(exitCode).toBe(0);
    expect(stdout).toBe(`done ${a}\ndone ${b}\n`);
  });
});

describe("kinds", () => {
  const counts = (kinds: { kind: string; count: number }[]) => kinds.map(({ kind, count }) => [kind, count]);

  test("the defined kinds come first in a fixed order, then the others, most used first", async () => {
    const home = tempHome();
    await create(home, { title: "a", kind: "ticket" });
    for (const status of STATUSES) await create(home, { title: status, kind: "review", status });
    await create(home, { title: "c", kind: "chore" });
    await create(home, { title: "d", kind: "chore" });
    await create(home, { title: "e", kind: "bug" });
    expect(counts((await shuJson(home, ["kinds"])).json.kinds)).toEqual([
      ["review-request", 0],
      ["feature", 0],
      ["bug", 1],
      ["alert", 0],
      ["research", 0],
      ["chore", 2],
      ["other", 0],
      ["review", STATUSES.length],
      ["ticket", 1],
    ]);
  });

  test("every defined kind says what it is for and names, in parentheses, a kind it is confused with", () => {
    expect(KINDS.map(({ kind }) => kind)).toEqual(["review-request", "feature", "bug", "alert", "research", "chore", "other"]);
    const named = Object.fromEntries(
      KINDS.map(({ kind, description }) => [
        kind,
        [...description.matchAll(/\(([^)]*)\)/g)].flatMap(([, inside]) => inside.split(/,? (?:or )?/)),
      ]),
    );
    expect(named).toEqual({
      "review-request": ["feature", "bug"],
      feature: ["bug", "chore"],
      bug: ["alert"],
      alert: ["bug"],
      research: ["bug"],
      chore: ["feature"],
      other: ["feature", "bug", "alert", "research", "chore"],
    });
    for (const { description } of KINDS) expect(description).not.toContain("\n");
  });

  test("a kind that differs from a defined one only in case is another kind", async () => {
    const home = tempHome();
    await create(home, { title: "a", kind: "bug" });
    await create(home, { title: "b", kind: "Bug" });
    const kinds = counts((await shuJson(home, ["kinds"])).json.kinds);
    expect(kinds).toContainEqual(["bug", 1]);
    expect(kinds.at(-1)).toEqual(["Bug", 1]);
  });

  test("the columns are as wide as the widest kind and count, defined or not", () => {
    const text = formatKinds([
      { kind: "bug", count: 100, description: "d" },
      { kind: "alert-investigation", count: 1, description: "e" },
    ]);
    expect(text).toBe(`bug${" ".repeat(18)}100  d\nalert-investigation  1    e`);
  });

  test("save warns on standard error about a kind it is given that is not defined", async () => {
    const home = tempHome();
    const warning = 'shu: warning: kind "ticket" is not a defined kind (see "shu kinds")\n';
    const created = await shu(home, ["save"], JSON.stringify({ title: "a", kind: "ticket", refs: ["abc-1"] }));
    expect(created.exitCode).toBe(0);
    expect(created.stderr).toBe(warning);
    const id = (await shuJson(home, ["find", "--ref", "abc-1"])).json.task.id;

    const json = await shu(home, ["save", "--json"], JSON.stringify({ id, kind: "ticket" }));
    expect(json.stderr).toBe(warning);
    expect(JSON.parse(json.stdout).result).toBe("updated");

    const defined = await shu(home, ["save", "--json"], JSON.stringify({ title: "b", kind: "chore" }));
    expect(defined.stderr).toBe("");
    // The stored kind was not the writer's choice in these
    expect((await shu(home, ["save"], JSON.stringify({ id, note: "n" }))).stderr).toBe("");
    const matched = await shu(home, ["save"], JSON.stringify({ title: "c", kind: "ticket", refs: ["abc-1"] }));
    expect(matched.stderr).toBe("");
  });

  test("the README and the spec list the defined kinds in their order", () => {
    const names = KINDS.map(({ kind }) => `\`${kind}\``);
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf-8");
    const spec = readFileSync(join(import.meta.dir, "..", "docs", "SPEC.md"), "utf-8");
    expect(readme).toContain(`Pick one of the defined kinds: ${names.join(", ")}.`);
    expect(spec).toContain(`a writer picks one of the defined kinds, ${names.join(" / ")},`);
    expect(spec).toContain(`in a fixed order: ${names.join(", ")}.`);
  });

  test("the kind shu-triage keeps from taking the user's pull requests is a defined kind", () => {
    const script = readFileSync(join(import.meta.dir, "..", "skills", "shu-triage", "triage.py"), "utf-8");
    const guarded = [...script.matchAll(/t\["kind"\] != "([^"]+)"/g)].map(([, kind]) => kind);
    expect(guarded.length).toBe(1);
    expect(isDefinedKind(guarded[0])).toBe(true);
  });

  test("kinds with the same count are ordered by code unit, not by task ID", () => {
    let random = 0;
    const ctx = testCtx({ random: () => random });
    const ids = (["ticket", "Ticket", "bug"] as const).map((kind, i) => {
      random = i * 0.49;
      return commands.save(ctx, JSON.stringify({ title: kind, kind })).task.id;
    });
    // Tasks are read in ID order, so this order is what the result would be without the tie-break
    expect(ids).toEqual([...ids].sort());
    expect(commands.kinds(ctx).kinds.map(({ kind }) => kind).slice(KINDS.length)).toEqual(["Ticket", "ticket"]);
  });

  test("the human-readable output is one kind per line, with the counts and the descriptions in columns", async () => {
    const home = tempHome();
    for (let i = 0; i < 10; i++) await create(home, { title: `b${i}`, kind: "bug" });
    await create(home, { title: "d", kind: "レビュー" });
    const lines = (await shu(home, ["kinds"])).stdout.split("\n");
    const description = (kind: string) => KINDS.find((known) => known.kind === kind)?.description;
    expect(lines[0]).toBe(`review-request  0   ${description("review-request")}`);
    expect(lines[2]).toBe(`bug             10  ${description("bug")}`);
    expect(lines[7]).toBe("レビュー        1");
    expect(lines.slice(8)).toEqual([""]);
  });
});

describe("show", () => {
  test("prints each ref on a line of its own, with its label in parentheses", async () => {
    const home = tempHome();
    const refs = ["abc-1", { ref: "abc-2", label: "Child ticket: client API" }];
    const id = await create(home, { title: "t", kind: "ticket", refs });
    expect((await shu(home, ["show", id])).stdout).toContain(
      "\nref: linear:ABC-1\nref: linear:ABC-2 (Child ticket: client API)\n",
    );
  });

  test("accepts just the words of the ID", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { json } = await shuJson(home, ["show", idWords(id)]);
    expect(json.task.id).toBe(id);
    expect(json.log).toEqual([]);
    expect(json.artifacts).toEqual([]);
  });

  test("--log <n> shows only the last n log entries and says how many there are", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", body: "the body" });
    for (const message of ["first", "second", "third"]) await shu(home, ["log", id, message]);
    const messages = async (args: string[]) => {
      const { json } = await shuJson(home, ["show", id, ...args]);
      expect(json.log_total).toBe(3);
      return json.log.map((entry: { message: string }) => entry.message);
    };

    expect(await messages([])).toEqual(["first", "second", "third"]);
    expect(await messages(["--log", "2"])).toEqual(["second", "third"]);
    expect(await messages(["--log", "0"])).toEqual([]);
    expect(await messages(["--log", "9"])).toEqual(["first", "second", "third"]);
    expect(await messages(["--log", "99999999999999999999"])).toEqual(["first", "second", "third"]);

    const some = (await shu(home, ["show", id, "--log", "2"])).stdout;
    expect(some).toContain("the body");
    expect(some).toContain("# Log (last 2 of 3)");
    expect(some).not.toContain("first");
    const none = (await shu(home, ["show", id, "--log", "0"])).stdout;
    expect(none).toContain("# Log (last 0 of 3)");
    expect(none).not.toContain("third");
    expect((await shu(home, ["show", id, "--log", "3"])).stdout).toMatch(/^# Log$/m);
    expect((await shu(home, ["show", id])).stdout).toMatch(/^# Log$/m);
  });

  test("--log 0 on a task without a log prints no log heading", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    expect((await shu(home, ["show", id, "--log", "0"])).stdout).not.toContain("# Log");
    expect((await shuJson(home, ["show", id, "--log", "0"])).json.log_total).toBe(0);
  });

  test.each(["-1", "1.5", "two", ""])("--log %p is invalid_input", async (value) => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { exitCode, json } = await shuJson(home, ["show", id, `--log=${value}`]);
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe("invalid_input");
  });
});

describe("save", () => {
  test("--remove-ref removes a ref", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", refs: ["abc-1", "abc-2"] });
    const { json } = await shuJson(home, ["save", "--remove-ref", "abc-1"], JSON.stringify({ id }));
    expect(json.result).toBe("updated");
    expect(json.task.refs).toEqual(["linear:ABC-2"]);
  });

  test("the human-readable output is the result and the ID", async () => {
    const home = tempHome();
    const { stdout } = await shu(home, ["save"], '{"title":"t","kind":"ticket","refs":["abc-1"]}');
    expect(stdout).toMatch(/^created \d{8}-[a-z]+-[a-z]+\n$/);
    const again = await shu(home, ["save"], '{"refs":["abc-1"]}');
    expect(again.stdout).toMatch(/^matched \d{8}-[a-z]+-[a-z]+\n$/);
  });

  test("a matched save reports the fields it did not apply", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket", refs: ["abc-1"] });
    const input = '{"title":"u","kind":"ticket","status":"todo","refs":["abc-1"]}';
    expect((await shu(home, ["save"], input)).stdout).toBe(
      `matched ${id} (not applied: title, status; save with the id to apply)\n`,
    );
    const { json } = await shuJson(home, ["save"], input);
    expect(json.skipped).toEqual(["title", "status"]);
    expect(json.task).toMatchObject({ id, title: "t", status: "open" });
  });
});

describe("log", () => {
  test("reads the message from stdin when it is omitted", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    await shu(home, ["log", id, "--author", "claude"], "line one\nline two\n");
    const { json } = await shuJson(home, ["show", id]);
    expect(json.log).toEqual([{ at: expect.any(String), author: "claude", message: "line one\nline two" }]);
  });

  test("prints the note and when the task was last updated, or the note it set", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const updated = (await shuJson(home, ["show", id])).json.task.updated;
    expect((await shu(home, ["log", id, "first"])).stdout).toBe(
      `logged ${id}\nnote (task last updated ${updated}): none\n` +
        "If this entry outdates the note or the body: --note on shu log, or shu save with the id\n",
    );
    expect((await shu(home, ["log", id, "second", "--note=- Next: the fix"])).stdout).toBe(
      `logged ${id}\nnote: - Next: the fix\n`,
    );
    expect((await shu(home, ["log", id, "third"])).stdout).toContain("): - Next: the fix\n");
  });

  test("--note can be given only once", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const { json } = await shuJson(home, ["log", id, "entry", "--note", "a", "--note", "b"]);
    expect(json.error.code).toBe("invalid_input");
    expect((await shuJson(home, ["show", id])).json.log).toEqual([]);
  });
});

describe("artifact", () => {
  async function setup() {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    const source = join(home, "report.md");
    writeFileSync(source, "first version\n");
    const stored = (name: string) => readFileSync(join(home, "tasks", id, "artifacts", name), "utf8");
    return { home, id, source, stored };
  }

  test("copies the file and keeps its name", async () => {
    const { home, id, source, stored } = await setup();
    const { exitCode } = await shu(home, ["artifact", id, source]);
    expect(exitCode).toBe(0);
    expect(stored("report.md")).toBe("first version\n");
    expect(readFileSync(source, "utf8")).toBe("first version\n");
  });

  test("--name changes the stored file name", async () => {
    const { home, id, source, stored } = await setup();
    await shu(home, ["artifact", id, source, "--name", "brief.md"]);
    expect(stored("brief.md")).toBe("first version\n");
  });

  test("an existing name is an error and the existing file is untouched", async () => {
    const { home, id, source, stored } = await setup();
    await shu(home, ["artifact", id, source]);
    writeFileSync(source, "second version\n");
    const { exitCode, json } = await shuJson(home, ["artifact", id, source]);
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe("artifact_exists");
    expect(stored("report.md")).toBe("first version\n");
  });

  test("--force overwrites", async () => {
    const { home, id, source, stored } = await setup();
    await shu(home, ["artifact", id, source]);
    writeFileSync(source, "second version\n");
    const { exitCode } = await shu(home, ["artifact", id, source, "--force"]);
    expect(exitCode).toBe(0);
    expect(stored("report.md")).toBe("second version\n");
  });

  test("a name that differs only in case never leaves the result disagreeing with what is stored", async () => {
    const { home, id, source, stored } = await setup();
    await shu(home, ["artifact", id, source, "--name", "brief.md"]);
    writeFileSync(source, "second version\n");
    const dir = join(home, "tasks", id, "artifacts");
    const caseInsensitive = existsSync(join(dir, "BRIEF.MD"));

    const plain = await shuJson(home, ["artifact", id, source, "--name", "Brief.md"]);
    const forced = await shuJson(home, ["artifact", id, source, "--name", "Brief.md", "--force"]);

    expect(forced.exitCode).toBe(0);
    expect(forced.json.name).toBe("Brief.md");
    expect(stored("Brief.md")).toBe("second version\n");
    if (caseInsensitive) {
      expect(plain.json.error.code).toBe("artifact_exists");
      expect(plain.json.error.message).toContain("brief.md");
      expect(readdirSync(dir)).toEqual(["Brief.md"]);
    } else {
      expect(plain.exitCode).toBe(0);
      expect(readdirSync(dir).sort()).toEqual(["Brief.md", "brief.md"]);
    }
  });

  test("reading from stdin requires --name", async () => {
    const { home, id } = await setup();
    const { exitCode, json } = await shuJson(home, ["artifact", id, "-"], "content");
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe("invalid_input");
  });

  test.each(["../escape.md", "a/b.md", "..", "."])(
    "a name that would leave artifacts/ is rejected: %p",
    async (name) => {
      const { home, id } = await setup();
      const { exitCode, json } = await shuJson(home, ["artifact", id, "-", "--name", name], "content");
      expect(exitCode).toBe(1);
      expect(json.error.code).toBe("invalid_input");
      expect((await shuJson(home, ["show", id])).json.artifacts).toEqual([]);
    },
  );

  test("a missing source file is an error", async () => {
    const { home, id } = await setup();
    const { exitCode, json } = await shuJson(home, ["artifact", id, join(home, "no-such-file")]);
    expect(exitCode).toBe(1);
    expect(json.error.code).toBe("invalid_input");
  });

  test("leaves no temporary files behind", async () => {
    const { home, id, source } = await setup();
    await shu(home, ["artifact", id, source]);
    await shu(home, ["artifact", id, source]);
    const { json } = await shuJson(home, ["path", id]);
    const names = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: json.path, dot: true }))).sort();
    expect(names).toEqual(["artifacts/report.md", "task.md"]);
  });
});

describe("help", () => {
  test("the usage and the shu skill name the same moments to log", async () => {
    const { stdout } = await shu(tempHome(), ["--help"]);
    const section = stdout.slice(stdout.indexOf("When to log"));
    const moments = [...section.matchAll(/^  - (.+): log\b/gm)].map((m) => m[1]!);
    expect(moments.length).toBe(3);
    expect(section.match(/^  - /gm)?.length).toBe(moments.length);

    const skill = readFileSync(join(SKILLS, "shu/SKILL.md"), "utf8");
    const skillSection = skill.match(/^## When to log\n([\s\S]*?)(?=^## )/m)?.[1] ?? "";
    expect([...skillSection.matchAll(/^- \*\*(.+)\*\*:/gm)].map((m) => m[1]!)).toEqual(moments);

    const flat = (text: string) => text.replace(/\s+/g, " ").toLowerCase();
    for (const text of [section, skillSection]) {
      expect(flat(text)).toContain("log what you learn when you learn it, before anything is settled.");
      expect(text).toMatch(/^ *Say in the entry when something is unverified or undecided\.$/m);
    }
  });

  test("the front matter of every skill parses and has a name and a description", () => {
    const files = [...new Bun.Glob("*/SKILL.md").scanSync({ cwd: SKILLS })];
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const file of files) {
      const frontMatter = readFileSync(join(SKILLS, file), "utf8").match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
      const { name, description } = parseYaml(frontMatter) as Record<string, unknown>;
      expect(name).toBe(file.split("/")[0]!);
      expect(typeof description).toBe("string");
    }
  });

  test("no arguments and --help print the usage and exit 0", async () => {
    const home = tempHome();
    for (const args of [[], ["--help"], ["-h"]]) {
      const { exitCode, stdout } = await shu(home, args);
      expect(exitCode).toBe(0);
      expect(stdout).toContain("shu save");
    }
  });

  test("--help after a command prints the usage of that command alone", async () => {
    const home = tempHome();
    const full = (await shu(home, ["--help"])).stdout;
    const commandNames = [...full.matchAll(/^  shu (\S+)/gm)].map((m) => m[1]!);
    expect(commandNames.length).toBeGreaterThan(0);
    for (const command of commandNames) {
      const { exitCode, stdout } = await shu(home, [command, "--help"]);
      expect(exitCode).toBe(0);
      const entries = [...stdout.matchAll(/^  shu (\S+)/gm)].map((m) => m[1]!);
      expect(entries).toEqual([command]);
      // The entry is the one the full usage prints, so the two cannot drift apart
      const entry = stdout.slice(stdout.indexOf("  shu "), stdout.indexOf("\n\n", stdout.indexOf("  shu ")));
      expect(full).toContain(`${entry}\n`);
      expect(stdout).toContain("shu --help");
    }
    const save = await shuJson(home, ["save", "--help"]);
    expect(Object.keys(save.json)).toEqual(["help"]);
    expect(save.json.help).toContain('"refs": ["...", {"ref": "...", "label": "..."}]');
    expect(save.json.help).not.toContain("shu log");
    expect((await shu(home, ["--help", "save"])).stdout).toBe((await shu(home, ["save", "--help"])).stdout);
  });

  test("--help after a command runs nothing, with or without its arguments", async () => {
    const home = tempHome();
    const id = await create(home, { title: "t", kind: "ticket" });
    for (const args of [["log", "--help"], ["log", id, "a message", "--help"], ["status", "done", id, "--help"]]) {
      const { exitCode, stdout } = await shu(home, args, "a message on standard input");
      expect(exitCode).toBe(0);
      expect(stdout).toStartWith("Usage:\n  shu ");
    }
    const { json } = await shuJson(home, ["show", id]);
    expect(json.log).toEqual([]);
    expect(json.task.status).toBe("open");
  });

  test("the usage of log alone also says when to log", async () => {
    const home = tempHome();
    const full = (await shu(home, ["--help"])).stdout;
    const whenToLog = full.slice(full.indexOf("When to log")).trimEnd();
    expect(whenToLog).toContain("You are about to wait for an answer");
    expect((await shu(home, ["log", "--help"])).stdout).toContain(whenToLog);
    expect((await shu(home, ["save", "--help"])).stdout).not.toContain("When to log");
  });

  test("the usage names the kinds command, every status, and the defined kinds", async () => {
    const { stdout } = await shu(tempHome(), ["--help"]);
    // The entry for a term: its line and the indented lines that continue it
    const entry = (term: string) => stdout.match(new RegExp(`^${term} .*(?:\\n {2,}.*)*`, "m"))?.[0] ?? "";
    expect(stdout).toMatch(/^  shu kinds$/m);
    expect(stdout).toMatch(/^  shu status <status> <id>\.\.\. \[--note <text>\]$/m);
    expect(entry("note")).toContain("shu list");
    for (const status of STATUSES) expect(entry("status")).toContain(status);
    expect(entry("kind")).toContain(KINDS.map(({ kind }) => kind).join(" / "));
  });

  test("--version", async () => {
    const { exitCode, stdout } = await shu(tempHome(), ["--version"]);
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});
