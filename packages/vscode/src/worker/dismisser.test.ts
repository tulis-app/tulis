import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { readStats } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDismisser, type Dismisser } from "./dismisser.js";
import { allTurnsDone, makeTurns } from "../test-support/turns.js";
import {
  createFolderTurns,
  SAVES_KEY,
  type FolderTurns,
} from "./folder-turns.js";
import { parseReply } from "./messages.js";
import type { DismissOutcome } from "./team-messages.js";

const control = vi.hoisted(
  (): { unreadable: boolean; saving: number; most: number } => ({
    unreadable: false,
    saving: 0,
    most: 0,
  }),
);

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    // Slow enough that two saves would overlap if nothing held one back.
    dismissCheck: async (
      ...args: Parameters<typeof pena.dismissCheck>
    ): ReturnType<typeof pena.dismissCheck> => {
      control.saving += 1;
      control.most = Math.max(control.most, control.saving);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const outcome = await pena.dismissCheck(...args);
      control.saving -= 1;
      return outcome;
    },
    loadDecisions: (root: string): ReturnType<typeof pena.loadDecisions> =>
      control.unreadable
        ? Promise.reject(new Error("words from the repo"))
        : pena.loadDecisions(root),
  };
});

// Each dismissal reads the repo through git.
const SLOW = { timeout: 30_000 };

const TEAM_WORDS = `version: 1
groups:
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

const CHECK = "template.rewrite";

let repo: TestRepo;

beforeEach(async () => {
  repo = await createTestRepo();
  await repo.commit({
    message: "docs",
    files: { ".tulis/variants.yaml": TEAM_WORDS },
  });
  await setName("Sam Lee");
  // Only the repo's own git settings count, not this machine's.
  const home = join(dirname(repo.dir), "empty-home");
  mkdirSync(home);
  for (const name of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME"]) {
    vi.stubEnv(name, home);
  }
});

afterEach(async () => {
  control.unreadable = false;
  control.saving = 0;
  control.most = 0;
  vi.useRealTimers();
  await allTurnsDone();
  vi.unstubAllEnvs();
  repo.cleanup();
});

async function setName(name: string): Promise<void> {
  await repo.git(["config", "user.name", name]);
}

function turnsAfter(learned: Promise<void>): FolderTurns {
  return createFolderTurns({ settled: () => learned });
}

function newDismisser(turns: FolderTurns = makeTurns()): Dismisser {
  return createDismisser({ gitPath: undefined }, makeTurns(), turns);
}

/** Dismisses, and waits for the stats to be counted. */
async function dismiss(
  check = CHECK,
  folder = repo.dir,
): Promise<DismissOutcome> {
  const turns = makeTurns();
  const outcome = await newDismisser(turns).dismiss({ folder, check });
  await turns.run(folder, () => Promise.resolve());
  const reply = { kind: "dismiss-reply", id: 1, outcome };
  expect(parseReply(reply)).toStrictEqual(reply);
  return outcome;
}

function saved(total: number): DismissOutcome {
  return { kind: "saved", total, hiddenFrom: 5 };
}

function decisions(): string {
  return join(repo.dir, ".tulis", "decisions");
}

function files(): string[] {
  try {
    return readdirSync(decisions()).sort();
  } catch {
    return [];
  }
}

async function dismissedInStats(): Promise<number | undefined> {
  const read = await readStats({ gitCommonDir: join(repo.dir, ".git") });
  return read.kind === "found"
    ? read.stats.checks.get(CHECK)?.dismissed
    : undefined;
}

describe("a dismissal", SLOW, () => {
  it("makes the writer's file, then counts again in it", async () => {
    expect(await dismiss()).toEqual(saved(1));
    expect(files()).toEqual(["sam-lee.yaml"]);
    expect(await dismiss()).toEqual(saved(2));
    expect(files()).toEqual(["sam-lee.yaml"]);
  });

  it("writes the check, the count and the writer's own day", async () => {
    // Already the next day in Auckland, but not yet in UTC.
    vi.stubEnv("TZ", "Pacific/Auckland");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 14, 20) });
    await dismiss();
    expect(readFileSync(join(decisions(), "sam-lee.yaml"), "utf8")).toBe(
      `# Flags this writer dismissed. Tulis adds these up across writers.
version: 1
dismissals:
  - check: template.rewrite
    count: 1
    last: "2026-06-15"
`,
    );
  });

  it("adds up every writer's, to the team total that hides", async () => {
    for (const [number, name] of ["Sam Lee", "Sam Lee", "Ana Diaz"].entries()) {
      await setName(name);
      expect(await dismiss()).toEqual(saved(number + 1));
    }
    expect(files()).toEqual(["ana-diaz.yaml", "sam-lee.yaml"]);
    expect(await dismiss()).toEqual(saved(4));
    expect(await dismiss()).toEqual(saved(5));
  });

  it("saves in the queue that every save shares", async () => {
    const saves = makeTurns();
    const run = vi.spyOn(saves, "run");
    const dismisser = createDismisser(
      { gitPath: undefined },
      saves,
      makeTurns(),
    );
    await dismisser.dismiss({ folder: repo.dir, check: CHECK });
    expect(run.mock.calls.map(([key]) => key)).toStrictEqual([SAVES_KEY]);
  });

  it("saves both of two made at once, one after the other", async () => {
    const dismisser = newDismisser();
    repo.writeFile("docs/a.md", "# A\n");
    // Two open folders of one repo still take turns.
    const outcomes = await Promise.all(
      [repo.dir, join(repo.dir, "docs")].map((folder) =>
        dismisser.dismiss({ folder, check: CHECK }),
      ),
    );
    expect(outcomes).toEqual([saved(1), saved(2)]);
    expect(control.most).toBe(1);
  });

  it("is answered while the folder is busy, and counted later", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turns = turnsAfter(busy);
    const request = { folder: repo.dir, check: CHECK };
    expect(await newDismisser(turns).dismiss(request)).toEqual(saved(1));
    expect(await dismissedInStats()).toBeUndefined();
    release();
    await turns.run(repo.dir, () => Promise.resolve());
    expect(await dismissedInStats()).toBe(1);
  });

  it("is saved even when the stats can't be written", async () => {
    const stats = join(repo.dir, ".git", "tulis", "stats.json");
    mkdirSync(stats, { recursive: true });
    expect(await dismiss()).toEqual(saved(1));
    expect(await dismiss()).toEqual(saved(2));
    rmSync(stats, { recursive: true });
  });

  it("is saved even when the team total can't be read", async () => {
    await dismiss();
    control.unreadable = true;
    expect(await dismiss()).toEqual(saved(1));
    control.unreadable = false;
    expect(await dismiss()).toEqual(saved(3));
  });
});

describe("a dismissal that is not saved", SLOW, () => {
  it("is of a term the team chose", async () => {
    expect(await dismiss("term.team-widget")).toEqual({ kind: "team-choice" });
    expect(files()).toEqual([]);
    expect(await dismissedInStats()).toBeUndefined();
  });

  it("has no user name to be saved under", async () => {
    // Empty, not unset: a name in this machine's system settings would count.
    await setName("");
    expect(await dismiss()).toEqual({ kind: "no-writer-name" });
    expect(files()).toEqual([]);
    expect(await dismissedInStats()).toBeUndefined();
  });

  it("leaves a damaged file as it was", async () => {
    repo.writeFile(".tulis/decisions/sam-lee.yaml", "version: [\n");
    expect(await dismiss()).toEqual({ kind: "refused" });
    expect(readFileSync(join(decisions(), "sam-lee.yaml"), "utf8")).toBe(
      "version: [\n",
    );
    expect(await dismissedInStats()).toBeUndefined();
  });

  it("is in no repo", async () => {
    const plain = join(dirname(repo.dir), "plain");
    mkdirSync(plain);
    expect(await dismiss(CHECK, plain)).toEqual({
      kind: "failed",
      problem: "not-a-repo",
      errorName: undefined,
    });
  });
});
