#!/usr/bin/env bun
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import pkg from "../package.json";
import * as commands from "./commands";
import { ShuError } from "./errors";
import { formatKinds, formatList, formatLogged, formatShow, formatTask } from "./format";

// One entry per command: shu <command> --help prints that entry alone
const USAGE = {
  list: `  shu list [--status <s>]... [--kind <k>]... [--all]
      List tasks, most recently updated first (open / waiting by default;
      --status todo for what is not started)`,
  show: `  shu show <id> [--log <n>]
      Show a task: metadata, body, log entries, and artifact file names.
      --log <n> shows only the last <n> log entries (0 for none); "log_total" in
      the JSON is the number of entries there are`,
  save: `  shu save [--remove-ref <ref>]...
      Create or update a task from JSON on standard input
        {"id": "...", "title": "...", "kind": "...", "status": "...", "note": "...",
         "refs": ["...", {"ref": "...", "label": "..."}], "body": "..."}
      With id, that task is updated: only the given fields change (and a new
      status clears the note unless one is given), and refs are added to the
      existing ones.
      A label says in one line what the ref is to the task ("Child ticket: client
      API"). Giving it replaces the stored one ("" removes it); a ref given
      alone keeps its label. --remove-ref removes the label with the ref.
      Without id, a task that already owns one of refs is matched: its refs and
      their labels are merged and nothing else changes. "skipped" lists the
      fields that were not applied; save again with the id to apply them.
      Otherwise a new task is created (title and kind required; status defaults
      to open, so pass todo for work that is not started).
      A kind that "shu kinds" does not define is saved, with a warning on
      standard error`,
  status: `  shu status <status> <id>... [--note <text>]
      Set the status of one or more tasks (shu status done aoi-kitsune akai-tsuru).
      Nothing is changed if any <id> does not name a task.
      --note sets the note of each task:
        shu status waiting aoi-kitsune --note "Waiting for the provider to reply"
      A note that starts with "-" is written --note="- text"`,
  find: `  shu find --ref <ref>
      Look up the task that owns a ref`,
  log: `  shu log <id> [message] [--author <name>] [--note <text>]
      Append one log entry (reads the message from standard input if omitted), then
      print the task's note, to check whether the entry has outdated it.
      The message is Markdown kept to "- " bullets, \`code\`, and links: several points
      go on bullets of their own. No headings or tables.
      --note also sets the note, after the entry is written (an empty text clears it):
        shu log <id> "Provider replied: a fix ships Friday" --note "Waiting for Friday's fix"
      A message that starts with "-" must come after "--" or from standard input,
      and a note that starts with "-" is written --note="- text":
        shu log <id> -- "- a bullet"`,
  artifact: `  shu artifact <id> <file> [--name <name>] [--force]
      Copy a file into the task (<file> of - reads standard input; needs --name)`,
  path: `  shu path <id>
      Print the absolute path of the task directory`,
  kinds: `  shu kinds
      List the defined kinds with what each means, then any other kind in use,
      with the number of tasks of each`,
};

const WHEN_TO_LOG = `When to log, for an agent working on a task: log what you learn when you learn it,
before anything is settled. The next session starts from the note, the body, and the
log, so keep the note on where the task stands now (--note) and fold what is settled
into the body (shu save with id and body).
  - A lookup or a subagent returns: log the facts it found
  - The user voices a concern, a preference, or a decision: log it
  - You are about to wait for an answer: log the options you gave and the open question
  Say in the entry when something is unverified or undecided.
  Leave out what the source can tell you again, such as a PR's review state or CI result.`;

const HELP = `shu — a local task store for humans and AI agents

Usage:
${Object.values(USAGE).join("\n")}

Common options:
  --json       Print only JSON to standard output (errors as {"error": {"code", "message"}})
               --help prints {"help"} and --version prints {"version"}
  --help, -h   Show this help; after a command (shu save --help), the usage of that command
  --version    Show the version

<id>     The full ID (20261001-aoi-kitsune) or just its words (aoi-kitsune)
kind     Free-form, but pick one of the defined kinds that "shu kinds" describes:
         ${commands.KINDS.map(({ kind }) => kind).join(" / ")}
status   todo (not started) / open (in progress) / waiting (blocked on someone else) /
         done / dropped
note     One line, no control characters, that says where the task stands: why it is in
         its status, such as who it is waiting on, or the next step. "shu list" shows it.
         It is cleared when the status changes without a new note
<ref>    github:<owner>/<repo>#<number>, linear:<KEY>-<number>, slack:<permalink>,
         notion:<page ID>, url:<URL>
         (URLs and short forms such as owner/repo#482 or abc-123 are normalized, so every
         URL of one pull request, issue, thread, or Notion page names the same ref)
Storage  ~/.shu (override with the SHU_HOME environment variable)

${WHEN_TO_LOG}`;

interface Output {
  data: unknown;
  text: string;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

const GLOBAL_OPTIONS: Options = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
};

type Command = keyof typeof USAGE;

const COMMAND_OPTIONS: Record<Command, Options> = {
  list: {
    status: { type: "string", multiple: true },
    kind: { type: "string", multiple: true },
    all: { type: "boolean" },
  },
  show: { log: { type: "string" } },
  save: { "remove-ref": { type: "string", multiple: true } },
  status: { note: { type: "string", multiple: true } },
  find: { ref: { type: "string" } },
  log: { author: { type: "string" }, note: { type: "string", multiple: true } },
  artifact: { name: { type: "string" }, force: { type: "boolean" } },
  path: {},
  kinds: {},
};

const ALL_OPTIONS: Options = Object.assign({}, GLOBAL_OPTIONS, ...Object.values(COMMAND_OPTIONS));

function usage(message: string): ShuError {
  return new ShuError("invalid_input", `${message} (see shu --help)`);
}

function parse(args: string[], options: Options) {
  try {
    return parseArgs({ args, options: { ...GLOBAL_OPTIONS, ...options }, allowPositionals: true });
  } catch (e) {
    throw usage((e as Error).message);
  }
}

// The command is the first positional, so an option value before it (--status done list) is not mistaken for it
function findCommandIndex(argv: string[]): number {
  try {
    const { tokens } = parseArgs({
      args: argv,
      options: ALL_OPTIONS,
      allowPositionals: true,
      strict: false,
      tokens: true,
    });
    return tokens.find((token) => token.kind === "positional")?.index ?? -1;
  } catch (e) {
    throw usage((e as Error).message);
  }
}

// --json after "--" is a positional (for example a log message), not the option
function wantsJson(argv: string[]): boolean {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

function expectPositionals(positionals: string[], min: number, max: number, synopsis: string): void {
  if (positionals.length < min || positionals.length > max) throw usage(`usage: shu ${synopsis}`);
}

// An agent that reads only "shu log --help" must still be told when to log
const commandHelp = (command: Command) =>
  [
    `Usage:\n${USAGE[command]}`,
    ...(command === "log" ? [WHEN_TO_LOG] : []),
    '"shu --help" explains <id>, kind, status, note, and <ref>, and lists every command',
  ].join("\n\n");

const isCommand = (name: string): name is Command => Object.hasOwn(USAGE, name);

function parseCount(value: string, option: string): number {
  if (!/^\d+$/.test(value)) throw usage(`${option} must be a non-negative integer: ${value}`);
  return Number(value);
}

async function dispatch(argv: string[]): Promise<Output> {
  const commandIndex = findCommandIndex(argv);
  const name = commandIndex === -1 ? undefined : argv[commandIndex];
  const rest = argv.filter((_, index) => index !== commandIndex);

  if (name !== undefined && !isCommand(name)) throw usage(`unknown command: ${name}`);
  const command = name;
  const { values, positionals } = parse(rest, command === undefined ? {} : COMMAND_OPTIONS[command]);
  if (values.version) return { data: { version: pkg.version }, text: pkg.version };
  if (values.help || command === undefined) {
    const help = command === undefined ? HELP : commandHelp(command);
    return { data: { help }, text: help };
  }

  const ctx: commands.Ctx = {
    home: resolve(process.env.SHU_HOME || join(homedir(), ".shu")),
    now: () => new Date(),
    random: Math.random,
  };

  switch (command) {
    case "list": {
      expectPositionals(positionals, 0, 0, "list [--status <s>]... [--kind <k>]... [--all]");
      const kinds = values.kind as string[] | undefined;
      const data = commands.list(ctx, {
        statuses: values.status as string[] | undefined,
        kinds,
        all: values.all as boolean | undefined,
      });
      // An empty default list must not read as an empty store while todo tasks are left out of it
      const unfiltered = values.status === undefined && !values.all;
      const todo =
        unfiltered && data.tasks.length === 0 ? commands.list(ctx, { statuses: ["todo"], kinds }).tasks.length : 0;
      const text =
        todo > 0 ? `No open or waiting tasks (${todo} todo: shu list --status todo)` : formatList(data.tasks);
      return { data, text };
    }
    case "show": {
      expectPositionals(positionals, 1, 1, "show <id> [--log <n>]");
      const limit = typeof values.log === "string" ? parseCount(values.log, "--log") : undefined;
      const data = commands.show(ctx, positionals[0], limit);
      return { data, text: formatShow(data.task, data.log, data.log_total, data.artifacts) };
    }
    case "save": {
      expectPositionals(positionals, 0, 0, "save [--remove-ref <ref>]...  (JSON on standard input)");
      const input = await Bun.stdin.text();
      const data = commands.save(ctx, input, (values["remove-ref"] as string[]) ?? []);
      // Only a kind the writer gave and save applied is the writer's choice: a matched save never applies it
      const kindGiven = data.result !== "matched" && "kind" in JSON.parse(input);
      if (kindGiven && !commands.isDefinedKind(data.task.kind)) {
        console.error(`shu: warning: kind "${data.task.kind}" is not a defined kind (see "shu kinds")`);
      }
      const skipped =
        data.skipped.length > 0 ? ` (not applied: ${data.skipped.join(", ")}; save with the id to apply)` : "";
      return { data, text: `${data.result} ${data.task.id}${skipped}` };
    }
    case "status": {
      expectPositionals(positionals, 2, Infinity, "status <status> <id>... [--note <text>]");
      const [status, ...ids] = positionals;
      const notes = (values.note as string[] | undefined) ?? [];
      // One note goes to every task named, so a second one cannot mean "one per task"
      if (notes.length > 1) throw usage("--note can be given only once");
      const data = commands.setStatus(ctx, status, ids, notes[0]);
      return { data, text: data.tasks.map((task) => `${task.status} ${task.id}`).join("\n") };
    }
    case "find": {
      expectPositionals(positionals, 0, 0, "find --ref <ref>");
      if (typeof values.ref !== "string") throw usage("usage: shu find --ref <ref>");
      const data = commands.find(ctx, values.ref);
      return { data, text: formatTask(data.task) };
    }
    case "log": {
      expectPositionals(positionals, 1, 2, "log <id> [message] [--author <name>] [--note <text>]");
      const notes = (values.note as string[] | undefined) ?? [];
      if (notes.length > 1) throw usage("--note can be given only once");
      const message = positionals[1] ?? (await Bun.stdin.text());
      const data = commands.log(ctx, positionals[0], message, values.author as string | undefined, notes[0]);
      return { data, text: formatLogged(data.task, notes.length > 0) };
    }
    case "artifact": {
      expectPositionals(positionals, 2, 2, "artifact <id> <file> [--name <name>] [--force]");
      const [id, file] = positionals;
      const source = file === "-" ? { data: await Bun.stdin.bytes() } : { path: file };
      const data = commands.artifact(ctx, id, source, {
        name: values.name as string | undefined,
        force: values.force as boolean | undefined,
      });
      return { data, text: data.path };
    }
    case "path": {
      expectPositionals(positionals, 1, 1, "path <id>");
      const data = commands.path(ctx, positionals[0]);
      return { data, text: data.path };
    }
    case "kinds": {
      expectPositionals(positionals, 0, 0, "kinds");
      const data = commands.kinds(ctx);
      return { data, text: formatKinds(data.kinds) };
    }
    default:
      throw usage(`unknown command: ${command}`);
  }
}

async function main(argv: string[]): Promise<number> {
  const json = wantsJson(argv);
  try {
    const { data, text } = await dispatch(argv);
    console.log(json ? JSON.stringify(data, null, 2) : text);
    return 0;
  } catch (e) {
    const error = e instanceof ShuError ? e : new ShuError("internal", (e as Error)?.message ?? String(e));
    if (json) {
      const body = { error: { code: error.code, message: error.message, ...error.details } };
      console.log(JSON.stringify(body, null, 2));
    } else {
      console.error(`shu: ${error.message}`);
    }
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
