import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import type { Observation } from "../extract/observation.js";
import type {
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import { checkObservations } from "./check-observations.js";
import type { CheckFlag } from "./check-model.js";
import { checkPage } from "./check-page.js";
import type { DismissalTotals } from "./confidence-model.js";

const SIGN_IN = "term.sign-in";
const END_PUNCT = "heading.end-punct";

// Both checks have the same clear winner and the same numbers, so the
// dismissal totals are the only thing that tells them apart. With 10 docs the
// score is about 0.77: just above strong, and under it after one dismissal.
const VALUES: readonly (readonly [string, number, number])[] = [
  ["log in", 100, 10],
  ["login", 0, 0],
];

function repoCounts(): IndexCounts {
  const dimensions = new Map<string, Map<string, ValueCount>>();
  const dimensionDocs = new Map<string, number>();
  for (const dimension of [SIGN_IN, END_PUNCT]) {
    const byValue = new Map<string, ValueCount>();
    for (const [value, observations, docs] of VALUES) {
      byValue.set(value, { observations, docs, weight: observations });
    }
    dimensions.set(dimension, byValue);
    dimensionDocs.set(dimension, 10);
  }
  const repo: ScopeCounts = { docs: 10, dimensions, dimensionDocs };
  return { repo, docTypes: new Map(), untypedDocs: 0 };
}

function observe(dimension: string, line: number): Observation {
  return {
    dimension,
    value: "login",
    range: { start: line, end: line + 1 },
    line,
    text: "text",
  };
}

function flagsWith(dismissals?: DismissalTotals): readonly CheckFlag[] {
  return checkObservations(
    [observe(SIGN_IN, 1), observe(END_PUNCT, 2)],
    repoCounts(),
    undefined,
    {
      threshold: 0.8,
      minDocs: 5,
      confidence: {
        weights: { share: 0.4, docs: 0.2, recency: 0.2, history: 0.2 },
        threshold: 0.8,
        minDocs: 5,
        recency: { kind: "equal", reason: "no-history" },
        groups: [],
        ...(dismissals === undefined ? {} : { dismissals }),
      },
    },
  ).flags;
}

function flagFor(
  flags: readonly CheckFlag[],
  dimension: string,
): CheckFlag | undefined {
  return flags.find((flag) => flag.observation.dimension === dimension);
}

function need(flag: CheckFlag | undefined): CheckFlag {
  if (flag === undefined) {
    throw new Error("expected a flag");
  }
  return flag;
}

describe("team dismissals on a page's flags", () => {
  it("shows both flags as strong with no dismissals", () => {
    const flags = flagsWith();
    expect(need(flagFor(flags, SIGN_IN)).confidence.level).toBe("strong");
    expect(need(flagFor(flags, END_PUNCT)).confidence.level).toBe("strong");
  });

  it("turns a dismissed check's flag into a hint and leaves the other alone", () => {
    const before = flagsWith();
    const after = flagsWith(new Map([[SIGN_IN, 1]]));
    const dismissed = need(flagFor(after, SIGN_IN));
    expect(dismissed.confidence.level).toBe("hint");
    expect(dismissed.confidence.dismissals).toBe(1);
    expect(dismissed.confidence.score).toBeCloseTo(
      need(flagFor(before, SIGN_IN)).confidence.score * 0.9,
      12,
    );
    expect(flagFor(after, END_PUNCT)).toEqual(flagFor(before, END_PUNCT));
  });

  it("marks the flag hidden at 5, so the page's shown flags lose it", () => {
    const before = flagsWith();
    const after = flagsWith(new Map([[SIGN_IN, 5]]));
    expect(need(flagFor(after, SIGN_IN)).confidence.level).toBe("hidden");
    // checkPage drops hidden flags with this same filter.
    const shown = after.filter((flag) => flag.confidence.level !== "hidden");
    expect(shown.map((flag) => flag.observation.dimension)).toEqual([
      END_PUNCT,
    ]);
    expect(flagFor(shown, END_PUNCT)).toEqual(flagFor(before, END_PUNCT));
  });
});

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

describe("checkPage with team dismissals", () => {
  let repo: TestRepo;
  let index: BuiltIndex;

  beforeAll(async () => {
    repo = await createTestRepo();
    const files: Record<string, string> = {};
    for (let n = 0; n < 8; n += 1) {
      files[`docs/guides/doc${String(n)}.md`] =
        "# Set up the agent\n\n## Next steps\n\nYou log in first.\n";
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

  function flagsWith(dismissals?: DismissalTotals): readonly CheckFlag[] {
    const result = checkPage({
      index,
      config: CONFIG,
      groups: GROUPS,
      path: "docs/guides/new.md",
      text: "# Set up the agent\n\n## Next steps.\n\nYou login first.\n",
      syntax: "markdown",
      ...(dismissals === undefined ? {} : { dismissals }),
    });
    if (result.kind !== "checked") {
      throw new Error("expected a checked page");
    }
    return result.outcome.flags;
  }

  it("drops the dismissed check's flag at 5 and leaves the other alone", () => {
    const before = flagsWith();
    expect(before.map((flag) => flag.observation.dimension).sort()).toEqual([
      END_PUNCT,
      SIGN_IN,
    ]);
    const after = flagsWith(new Map([[SIGN_IN, 5]]));
    expect(after.map((flag) => flag.observation.dimension)).toEqual([
      END_PUNCT,
    ]);
    expect(flagFor(after, END_PUNCT)).toEqual(flagFor(before, END_PUNCT));
  });

  it("keeps the flag, lowered and counted, below 5", () => {
    const before = flagsWith();
    const after = flagsWith(new Map([[SIGN_IN, 4]]));
    const lowered = need(flagFor(after, SIGN_IN));
    expect(lowered.confidence.dismissals).toBe(4);
    expect(lowered.confidence.score).toBeLessThan(
      need(flagFor(before, SIGN_IN)).confidence.score,
    );
    expect(flagFor(after, END_PUNCT)).toEqual(flagFor(before, END_PUNCT));
  });
});
