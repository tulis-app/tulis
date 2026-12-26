// Choosing a term from end to end, with the worker's own code in this thread
// and a real repo, and the command line's check of the same page.
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseReply, type EngineReply } from "./messages.js";

const thread = vi.hoisted((): { port: unknown } => ({ port: null }));

vi.mock("node:worker_threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:worker_threads")>()),
  workerData: { gitPath: undefined },
  get parentPort() {
    return thread.port;
  },
}));

/** What this test needs of the command line, loaded as the test runs. */
interface CommandLine {
  runCli(args: string[], io: object): Promise<number>;
}

const WAIT = { timeout: 50_000, interval: 10 };

const replies = new Map<number, EngineReply>();
const port = Object.assign(new EventEmitter(), {
  postMessage(value: unknown): void {
    const reply = parseReply(value);
    if (reply === undefined) throw new Error("A reply that can't be read.");
    if (reply.kind !== "index-progress") replies.set(reply.id, reply);
  },
});

let lastId = 0;

function send(kind: string, more: object = {}): number {
  lastId += 1;
  port.emit("message", { kind, id: lastId, folder: repo.dir, ...more });
  return lastId;
}

async function reply(id: number): Promise<EngineReply> {
  await vi.waitFor(() => {
    expect(replies.has(id)).toBe(true);
  }, WAIT);
  const found = replies.get(id);
  if (found === undefined) throw new Error("No reply.");
  return found;
}

async function ask(kind: string, more: object = {}): Promise<unknown> {
  const answered = await reply(send(kind, more));
  return "outcome" in answered ? answered.outcome : answered;
}

const DRAFT = "# Draft\n\nOpen the widget.\n\nClose the gizmo.\n";

/** Each flag of the draft as "line: style". */
async function flags(): Promise<string[]> {
  const answered = await reply(
    send("check", {
      file: join(repo.dir, "docs", "draft.md"),
      text: DRAFT,
      count: false,
      whole: true,
    }),
  );
  if (answered.kind !== "check-reply" || answered.outcome.kind !== "checked") {
    throw new Error("Not checked.");
  }
  return answered.outcome.flags
    .filter((flag) => flag.term === "team-widget")
    .map(
      (flag) => `${String(flag.start.line + 1)}: ${flag.details.target.text}`,
    );
}

/** The same from `tulis check`. */
async function cliFlags(): Promise<string[]> {
  const cli = await vi.importActual<CommandLine>("../../../cli/src/run-cli.js");
  let out = "";
  const stdout = {
    write(text: string) {
      out += text;
    },
  };
  await cli.runCli(
    ["check", "docs/draft.md", "--scope", "file", "--format", "json"],
    {
      cwd: repo.dir,
      env: process.env,
      stdout,
      stderr: { write: () => undefined },
      prompt: new PassThrough(),
    },
  );
  const report: unknown = JSON.parse(out);
  return flagsIn(report).map(
    ({ range, expected }) => `${String(range.start.line)}: "${expected}"`,
  );
}

interface CliFlag {
  readonly checkId: string;
  readonly expected: string;
  readonly range: { readonly start: { readonly line: number } };
}

function isFlag(value: unknown): value is CliFlag {
  return (
    typeof value === "object" &&
    value !== null &&
    "checkId" in value &&
    "expected" in value &&
    "range" in value
  );
}

/** The flags of the team's group in the command line's JSON. */
function flagsIn(value: unknown): CliFlag[] {
  if (isFlag(value)) {
    return value.checkId === "term.team-widget" ? [value] : [];
  }
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(flagsIn);
}

let repo: TestRepo;

beforeAll(async () => {
  thread.port = port;
  await import("./editor-worker.js");
  repo = await createTestRepo({ branch: "main" });
  const words =
    "# Set up the words\n\nPress the big round button.\n\nTap the big round button.\n\nPress the small side handle.\n\nTap the small side handle.\n";
  const files: Record<string, string> = {
    "docs/words-1.md": words,
    "docs/words-2.md": words,
    ".tulis/variants.yaml":
      "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants: [widget, gizmo]\n",
  };
  for (let number = 1; number <= 6; number += 1) {
    files[`docs/page-${String(number)}.md`] =
      `# Set up page ${String(number)}\n\nOpen the widget first.\n`;
  }
  await repo.commit({ message: "docs", files });
  await repo.git(["config", "user.name", "Sam Lee"]);
  repo.writeFile("docs/draft.md", DRAFT);
}, 60_000);

afterAll(async () => {
  // Answered only after the counting and the looks for word pairs.
  await ask("pairs");
  await ask("clear");
  repo.cleanup();
}, 60_000);

const variants = () =>
  readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8");

describe("choosing a term", { timeout: 60_000 }, () => {
  it("turns the flag round, and back again", async () => {
    await ask("index");
    expect(await flags()).toEqual(['5: "widget"']);
    expect(await ask("terms", { group: "team-widget" })).toEqual({
      kind: "terms",
      groups: [
        {
          id: "team-widget",
          words: [
            { word: "widget", docs: 6 },
            { word: "gizmo", docs: 0 },
          ],
          chosen: undefined,
        },
      ],
    });
    const before = variants();

    expect(
      await ask("choose-term", { group: "team-widget", word: "gizmo" }),
    ).toEqual({ kind: "saved" });
    expect(await flags()).toEqual(['3: "gizmo", chosen by your team']);
    expect(await cliFlags()).toEqual(['3: "gizmo"']);
    expect(
      await ask("choose-term", { group: "team-widget", word: "gizmo" }),
    ).toEqual({ kind: "unchanged" });

    expect(await ask("choose-term", { group: "team-widget" })).toEqual({
      kind: "saved",
    });
    expect(variants()).toBe(before);
    expect(await flags()).toEqual(['5: "widget"']);
    expect(await cliFlags()).toEqual(['5: "widget"']);
  });

  it("lands beside an answer about a word pair", async () => {
    await ask("index");
    const found = await ask("pairs");
    expect(found).toMatchObject({ kind: "found" });
    const answer = send("answer", {
      pair: "press-tap",
      words: ["press", "tap"],
      answer: "yes",
    });
    const choice = send("choose-term", {
      group: "team-widget",
      word: "widget",
    });
    expect(await reply(answer)).toMatchObject({ outcome: { kind: "saved" } });
    expect(await reply(choice)).toMatchObject({ outcome: { kind: "saved" } });
    expect(variants()).toContain("preferred: widget");
    expect(variants()).toMatch(/press/);
  });
});
