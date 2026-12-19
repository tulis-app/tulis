import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import type { GroupSwaps } from "../history/history-model.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import type { CheckFlag } from "./check-model.js";
import { checkPage, type CheckPageOptions } from "./check-page.js";
import type { LevelCutoffs } from "./confidence-model.js";

// The helper repo is indexed through a worker thread; give setup room.
const T = 60_000;

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG, include: ["docs/**/*.md"] };
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];

function guide(signIn: string): string {
  return `# Set up the agent\n\n## Next steps\n\nYou ${signIn} first.\n`;
}

const swaps = (commits: number, from = "login"): GroupSwaps => ({
  groupId: "sign-in",
  commits,
  directions: [{ from, to: "log in", swaps: commits, commits, newestTime: 1 }],
  examples: [],
});

let repo: TestRepo;
let index: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = {};
  for (let n = 0; n < 8; n += 1) {
    files[`docs/guides/doc${String(n)}.md`] = guide("log in");
  }
  await repo.commit({ message: "docs", files });
  index = await buildIndex({
    runner: createGitRunner(await findGit(), repo.dir),
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
});

function flagsOf(
  options: {
    readonly index?: BuiltIndex;
    readonly groupSwaps?: readonly GroupSwaps[];
    readonly levelCutoffs?: LevelCutoffs;
  } = {},
): readonly CheckFlag[] {
  const check: CheckPageOptions = {
    index: options.index ?? index,
    config: CONFIG,
    groups: GROUPS,
    path: "docs/guides/new.md",
    text: guide("login"),
    syntax: "markdown",
    ...(options.groupSwaps === undefined
      ? {}
      : { groupSwaps: options.groupSwaps }),
    ...(options.levelCutoffs === undefined
      ? {}
      : { levelCutoffs: options.levelCutoffs }),
  };
  const result = checkPage(check);
  if (result.kind !== "checked") {
    throw new Error("expected a checked page");
  }
  return result.outcome.flags;
}

function firstFlag(flags: readonly CheckFlag[]): CheckFlag {
  const [flag] = flags;
  if (flag === undefined) {
    throw new Error("expected a flag");
  }
  return flag;
}

describe("checkPage confidence", () => {
  it(
    "gives a flag a confidence from its share and docs",
    { timeout: T },
    () => {
      const flag = firstFlag(flagsOf());
      expect(flag.observation.dimension).toBe("term.sign-in");
      expect(flag.confidence.inputs.map((input) => input.name)).toEqual([
        "share",
        "docs",
      ]);
      // A share of 1 and 8 docs, with the default weights 0.4 and 0.2.
      const docs = Math.log(8 / 5) / Math.log(50 / 5);
      expect(flag.confidence.score).toBeCloseTo(
        (0.4 * 1 + 0.2 * docs) / 0.6,
        10,
      );
      expect(flag.confidence.level).toBe("hint");
      expect(flag.confidence.historyFix).toBeUndefined();
    },
  );

  it("leaves recency out when the docs are weighted equally, and adds it when weighted", () => {
    expect(index.recency.kind).toBe("equal");
    const weighted: BuiltIndex = {
      ...index,
      recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    };
    const flag = firstFlag(flagsOf({ index: weighted }));
    expect(flag.confidence.inputs.map((input) => input.name)).toEqual([
      "share",
      "docs",
      "recency",
    ]);
    const recency = flag.confidence.inputs[2];
    expect(recency?.weight).toBe(0.2);
  });

  it("uses history for the flag's group and names the edit", () => {
    const base = firstFlag(flagsOf());
    const flag = firstFlag(flagsOf({ groupSwaps: [swaps(4)] }));
    expect(flag.confidence.inputs.map((input) => input.name)).toEqual([
      "share",
      "docs",
      "history",
    ]);
    const history = flag.confidence.inputs[2];
    expect(history?.score).toBeCloseTo(5 / 6, 10);
    expect(flag.confidence.score).toBeGreaterThan(base.confidence.score);
    expect(flag.confidence.historyFix).toEqual({
      from: "login",
      to: "log in",
      commits: 4,
    });
  });

  it("lowers the score for history away from the house style", () => {
    const base = firstFlag(flagsOf());
    const away: GroupSwaps = {
      groupId: "sign-in",
      commits: 5,
      directions: [
        { from: "log in", to: "login", swaps: 5, commits: 5, newestTime: 1 },
      ],
      examples: [],
    };
    const flag = firstFlag(flagsOf({ groupSwaps: [away] }));
    expect(flag.confidence.score).toBeLessThan(base.confidence.score);
    expect(flag.confidence.historyFix).toBeUndefined();
  });

  it("ignores history of another group", () => {
    const other: GroupSwaps = { ...swaps(4), groupId: "other-group" };
    const flag = firstFlag(flagsOf({ groupSwaps: [other] }));
    expect(flag.confidence.inputs.map((input) => input.name)).toEqual([
      "share",
      "docs",
    ]);
  });

  it("drops a flag below the hint cut-off and keeps one at it", () => {
    const flag = firstFlag(flagsOf());
    const score = flag.confidence.score;
    expect(
      flagsOf({ levelCutoffs: { strong: 1, hint: score + 0.01 } }),
    ).toEqual([]);
    expect(flagsOf({ levelCutoffs: { strong: 1, hint: score } })).toHaveLength(
      1,
    );
  });

  it("marks a flag strong at the strong cut-off", () => {
    const score = firstFlag(flagsOf()).confidence.score;
    const strong = firstFlag(
      flagsOf({ levelCutoffs: { strong: score, hint: 0 } }),
    );
    expect(strong.confidence.level).toBe("strong");
  });
});
