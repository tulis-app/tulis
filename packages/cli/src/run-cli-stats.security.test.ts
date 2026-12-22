import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import {
  capture,
  COMMIT_DATE,
  repoWithDocs,
  savePendingList,
} from "./test-support.js";

const isWindows = process.platform === "win32";
const repos: TestRepo[] = [];
const folders: string[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A distinct word for each thing that must never reach the stats. */
const MARKERS = {
  docText: "walrusword",
  pageText: "wombatword",
  folder: "marmotfolder",
  file: "narwhalfile",
  branch: "ocelotbranch",
  writer: "quokkawriter",
  groupId: "axolotl",
  houseWord: "kiwicloud",
  otherWord: "pumacloud",
  pairFirst: "ibexword",
  pairSecond: "yakword",
} as const;

const PAGE = `docs/${MARKERS.folder}/${MARKERS.file}.md`;
const GROUP = `${MARKERS.groupId}-cloud`;
const CHECK = `term.${GROUP}`;

function pageText(word: string, extra: string): string {
  return `# Set up the agent\n\n## Next steps\n\nOpen ${word} with the ${extra} key.\n`;
}

/** A repo where every marker is in use. */
async function markerRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = {
    ".tulis/variants.yaml": `version: 1\ngroups:\n  - id: ${GROUP}\n    kind: synonym\n    variants: ["${MARKERS.houseWord}", "${MARKERS.otherWord}"]\n`,
  };
  for (let i = 1; i <= 8; i++) {
    files[`docs/${MARKERS.folder}/guide-${String(i)}.md`] = pageText(
      MARKERS.houseWord,
      MARKERS.docText,
    );
  }
  await repo.commit({ message: "prod docs", files, date: COMMIT_DATE });
  await repo.createBranch(MARKERS.branch);
  await repo.checkout(MARKERS.branch);
  await repo.git(["config", "user.name", MARKERS.writer]);
  repo.writeFile(PAGE, pageText(MARKERS.otherWord, MARKERS.pageText));
  return repo;
}

async function tulis(repo: TestRepo, args: readonly string[]): Promise<string> {
  const run = capture(repo.dir);
  expect(await runCli([...args], run.io)).toBe(0);
  return run.stdout();
}

describe("what tulis stats can give away", () => {
  it(
    "holds no doc text, path, branch, writer or team word",
    { timeout: 60_000 },
    async () => {
      const repo = await markerRepo();
      await tulis(repo, ["index"]);
      const text = await tulis(repo, ["check", PAGE]);
      const json = await tulis(repo, ["check", PAGE, "--format", "json"]);
      await tulis(repo, ["dismiss", CHECK]);
      await tulis(repo, ["fix", PAGE, "--write"]);
      savePendingList(
        repo,
        JSON.stringify({
          groups: [
            {
              id: `${MARKERS.pairFirst}-${MARKERS.pairSecond}`,
              words: [MARKERS.pairFirst, MARKERS.pairSecond],
              templates: { templatePairs: 3, docs: 4, examples: [] },
              history: null,
            },
          ],
          overLimit: 0,
        }),
      );
      await tulis(repo, [
        "variants",
        "accept",
        `${MARKERS.pairFirst}-${MARKERS.pairSecond}`,
      ]);
      const shown = await tulis(repo, ["stats"]);
      const stored = readFileSync(
        join(repo.dir, ".git", "tulis", "stats.json"),
        "utf8",
      );

      for (const marker of Object.values(MARKERS)) {
        expect(stored.toLowerCase()).not.toContain(marker);
        expect(shown.toLowerCase()).not.toContain(marker);
      }

      // Every marker was really in play.
      for (const marker of [
        CHECK,
        MARKERS.houseWord,
        MARKERS.otherWord,
        MARKERS.docText,
        MARKERS.folder,
        MARKERS.file,
      ]) {
        expect(text + json).toContain(marker);
      }
      expect(readFileSync(join(repo.dir, PAGE), "utf8")).toContain(
        `${MARKERS.houseWord} with the ${MARKERS.pageText}`,
      );
      expect(await repo.git(["rev-parse", "--abbrev-ref", "HEAD"])).toContain(
        MARKERS.branch,
      );
      expect(
        readFileSync(
          join(repo.dir, ".tulis", "decisions", `${MARKERS.writer}.yaml`),
          "utf8",
        ),
      ).toContain(CHECK);
      expect(
        readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8"),
      ).toContain(MARKERS.pairSecond);

      // And all of it was counted.
      expect(stored).toContain('"pairsAccepted": 1');
      expect(shown).toContain("Your own word groups");
    },
  );
});

describe("tulis stats and links", () => {
  it.skipIf(isWindows)(
    "gives a plain error for a stats file that is a link",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithDocs(1);
      repos.push(repo);
      const outside = mkdtempSync(join(tmpdir(), "tulis-stats-out-"));
      folders.push(outside);
      const secret = join(outside, "secret.json");
      writeFileSync(secret, '{"version":2}');
      mkdirSync(join(repo.dir, ".git", "tulis"));
      const file = join(repo.dir, ".git", "tulis", "stats.json");
      symlinkSync(secret, file);
      // Control: a plain read follows the link.
      expect(readFileSync(file, "utf8")).toBe('{"version":2}');

      const run = capture(repo.dir);
      expect(await runCli(["stats"], run.io)).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toContain("is a link or not a real folder");
      expect(run.stderr()).not.toContain(outside);
      expect(run.stderr()).not.toMatch(/\n\s+at /);
    },
  );
});
