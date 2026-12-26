import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  buildIndex,
  checkSessionPage,
  collectCheckEvidence,
  createPageLocator,
  openPageCheckSession,
  type CheckFlag,
  type EvidenceLine,
  type TemplateRewrite,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createEvidenceFinder,
  type EvidenceFinder,
} from "./evidence-finder.js";
import { createFlagDescriber } from "./flag-details.js";
import { createFolderTurns } from "./folder-turns.js";
import {
  parseReply,
  type EvidenceExample,
  type EvidenceOutcome,
  type EvidenceSubject,
  type ExampleOutcome,
} from "./messages.js";
import { openFolder } from "./open-folder.js";
import { createPageChecker } from "./page-checker.js";

type Found = Awaited<
  ReturnType<typeof import("@tulis/pena").collectFlagEvidence>
>;

/** Records the work on the folder, and can hold it or change what it gives. */
const control = vi.hoisted(
  (): {
    events: string[];
    hold: Promise<void> | undefined;
    fail: Error | undefined;
    found: unknown;
  } => ({ events: [], hold: undefined, fail: undefined, found: undefined }),
);

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    buildIndex: async (
      options: Parameters<typeof pena.buildIndex>[0],
    ): ReturnType<typeof pena.buildIndex> => {
      control.events.push("search in");
      await control.hold;
      if (control.fail !== undefined) throw control.fail;
      return pena.buildIndex(options);
    },
    collectFlagEvidence: async (
      options: Parameters<typeof pena.collectFlagEvidence>[0],
    ): ReturnType<typeof pena.collectFlagEvidence> => {
      const found =
        (control.found as Found | undefined) ??
        (await pena.collectFlagEvidence(options));
      control.events.push("search out");
      return found;
    },
    readExampleDoc: async (
      options: Parameters<typeof pena.readExampleDoc>[0],
    ): ReturnType<typeof pena.readExampleDoc> => {
      if (control.fail !== undefined) throw control.fail;
      return pena.readExampleDoc(options);
    },
    openPageCheckSession: async (
      ...args: Parameters<typeof pena.openPageCheckSession>
    ): ReturnType<typeof pena.openPageCheckSession> => {
      control.events.push("check in");
      return pena.openPageCheckSession(...args);
    },
    checkSessionPage: async (
      ...args: Parameters<typeof pena.checkSessionPage>
    ): ReturnType<typeof pena.checkSessionPage> => {
      const result = await pena.checkSessionPage(...args);
      control.events.push("check out");
      return result;
    },
  };
});

// Each search reads a repo through git, and the first one learns it.
const SLOW = { timeout: 30_000 };
const SETUP = { gitPath: undefined };
const PAGE = "docs/guides/page.md";
const BIDI = String.fromCodePoint(0x202e);
const BELL = String.fromCodePoint(7);
const SECRET = "[x](command:evil) secret";

const TEAM_WORDS = `version: 1
groups:
  - id: log-in
    kind: verb-noun
    noun: login
    verb: log in
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

const SENTENCE = "To begin, log in to the SAP portal.";

function guide(number: number): string {
  return [
    "# Set up the agent",
    "",
    SENTENCE,
    "",
    "## Save your work",
    "",
    "1. Click **Save**.",
    "2. Click **Close**.",
    "",
    `Then open the widget in part ${"x".repeat(number)}.`,
    "",
  ].join("\n");
}

const DRIFT = [
  "# New page",
  "",
  "login to the SAP portal to begin",
  "",
  "## Save Your Work Now",
  "",
  "Open the gizmo.",
  "",
].join("\n");

const LOG_IN: EvidenceSubject = {
  kind: "value",
  dimension: "term.log-in.verb",
  value: "log in",
  docType: undefined,
};

async function houseRepo(
  docs: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const made = await createTestRepo();
  await made.commit({
    message: "docs",
    files: { ".tulis/variants.yaml": TEAM_WORDS, ...docs },
  });
  made.writeFile(PAGE, "# Saved\n");
  return made;
}

const guides: Record<string, string> = {};
for (let number = 1; number <= 8; number += 1) {
  guides[`docs/guides/guide-${String(number)}.md`] = guide(number);
}

let repo: TestRepo;
let outside: string;

beforeAll(async () => {
  repo = await houseRepo(guides);
  outside = mkdtempSync(join(tmpdir(), "tulis-outside-"));
}, 60_000);

afterAll(() => {
  repo.cleanup();
  rmSync(outside, { recursive: true, force: true });
});

afterEach(() => {
  control.events.length = 0;
  control.hold = undefined;
  control.fail = undefined;
  control.found = undefined;
});

const learned = { settled: () => Promise.resolve() };

function newFinder(learning = learned): EvidenceFinder {
  return createEvidenceFinder(SETUP, createFolderTurns(learning));
}

async function find(
  subject: EvidenceSubject,
  docs = repo,
  finder = newFinder(),
): Promise<EvidenceOutcome> {
  const outcome = await finder.find({
    folder: docs.dir,
    file: join(docs.dir, PAGE),
    subject,
  });
  // The extension's own check accepts the answer, and changes nothing in it.
  const reply = { kind: "evidence-reply", id: 1, outcome };
  expect(parseReply(reply)).toStrictEqual(reply);
  return outcome;
}

function examplesOf(outcome: EvidenceOutcome): readonly EvidenceExample[] {
  if (outcome.kind !== "found") {
    throw new Error(`not found: ${JSON.stringify(outcome)}`);
  }
  return outcome.examples;
}

async function read(
  file: string,
  blob: string,
  folder = repo.dir,
): Promise<ExampleOutcome> {
  const outcome = await newFinder().read({ folder, file, blob });
  const reply = { kind: "example-reply", id: 1, outcome };
  expect(parseReply(reply)).toStrictEqual(reply);
  return outcome;
}

function gate(): { until: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

const pathOf = ({ folder, name }: EvidenceExample): string =>
  `${folder}/${name}`;

describe("the examples of a flag", SLOW, () => {
  it("are the ones the engine finds for each flag of a page", async () => {
    const opened = await openFolder(SETUP, repo.dir);
    if (opened === undefined) throw new Error("no repo");
    const { runner, config, groups } = opened.repo;
    const session = await openPageCheckSession(opened.repo);
    const result = await checkSessionPage(
      session,
      { path: PAGE, content: { kind: "text", text: DRIFT } },
      { scope: "changed" },
    );
    if (result.kind !== "checked") throw new Error("not checked");
    const index = await buildIndex({ runner, config, groups });
    const describeSubject = createFlagDescriber({
      text: DRIFT,
      docType:
        result.page.docType.from === "none"
          ? undefined
          : result.page.docType.type,
      locate: createPageLocator(DRIFT),
    });
    const expected = async (
      subject: CheckFlag | TemplateRewrite,
    ): Promise<readonly EvidenceLine[]> => {
      const common = { runner, groups, index, pagePath: PAGE };
      if (!("observation" in subject)) {
        const evidence = await collectCheckEvidence({
          ...common,
          requests: [],
          templates: {
            hashes: [subject.match.hash],
            maxFileSize: config.maxFileSize,
          },
        });
        return evidence.getTemplate(subject.match.hash);
      }
      const request = {
        dimension: subject.observation.dimension,
        value: subject.winner,
        scope: subject.verdict.scope,
      };
      const evidence = await collectCheckEvidence({
        ...common,
        requests: [request],
      });
      return evidence.get(request);
    };

    const subjects = [...result.page.outcome.flags, ...result.page.rewrites];
    expect(result.page.rewrites.length).toBeGreaterThan(0);
    let withExamples = 0;
    for (const subject of subjects) {
      const wanted = describeSubject(subject).evidence?.subject;
      if (wanted === undefined) throw new Error("no evidence");
      const lines = await expected(subject);
      const examples = examplesOf(await find(wanted));
      expect(
        examples.map((found) => [found.file, found.line, found.text]),
      ).toEqual(lines.map((line) => [line.file, line.line - 1, line.text]));
      for (const found of examples) {
        expect(pathOf(found)).toBe(found.file);
        expect(found.blob).toBe(
          index.docs.find((doc) => doc.path === found.file)?.blobId,
        );
      }
      if (examples.length > 0) withExamples += 1;
    }
    expect(withExamples).toBeGreaterThan(1);
  });

  it("lead to the doc's text and the writer's own copy", async () => {
    const [first] = examplesOf(await find(LOG_IN));
    if (first === undefined) throw new Error("no example");
    const committed = readFileSync(join(repo.dir, first.file), "utf8");
    expect(await read(first.file, first.blob)).toEqual({
      kind: "read",
      text: committed,
      ownCopy: join(realpathSync(repo.dir), ...first.file.split("/")),
    });
  });

  it("are none for a page that can't be located", async () => {
    const outcome = await newFinder().find({
      folder: repo.dir,
      file: join(outside, "page.md"),
      subject: LOG_IN,
    });
    expect(outcome).toEqual({ kind: "found", examples: [] });
    expect(control.events).toEqual([]);
  });

  it("are cut like the command line's, five at most, and none unsendable", async () => {
    const found = (file: string, text: string) => ({
      file,
      line: 3,
      text,
      blobId: "a".repeat(40),
    });
    const face = String.fromCodePoint(0x1f600);
    control.found = [
      found(`bad${String.fromCodePoint(0)}.md`, "left out"),
      { ...found("bad.md", "left out"), blobId: "HEAD" },
      found("a.md", face.repeat(100)),
      found("docs/deep/b.md", face.repeat(101)),
      ...["c", "d", "e", "f"].map((name) => found(`${name}.md`, "x")),
    ];
    const examples = examplesOf(await find(LOG_IN));
    expect(examples.map((example) => example.file)).toEqual([
      "a.md",
      "docs/deep/b.md",
      "c.md",
      "d.md",
      "e.md",
    ]);
    expect(examples[0]).toMatchObject({
      line: 2,
      name: "a.md",
      folder: "",
      text: face.repeat(100),
    });
    expect(examples[1]).toMatchObject({
      name: "b.md",
      folder: "docs/deep",
      text: `${face.repeat(97)}...`,
    });
  });

  it("make odd names and lines safe, and keep the path exact", async () => {
    // Windows refuses control characters in file names.
    const odd = process.platform === "win32" ? "" : `${BELL}\n`;
    const folder = `docs/o${BIDI}dd`;
    const name = `a${BIDI}${odd}.md`;
    const line = `To begin, log in to the ${BIDI}SAP portal${BELL}.`;
    const hostile = await houseRepo({
      [`${folder}/${name}`]: `# Set up\n\n${line}\n`,
    });
    try {
      const [found] = examplesOf(await find(LOG_IN, hostile));
      if (found === undefined) throw new Error("no example");
      expect(found.file).toBe(`${folder}/${name}`);
      expect(found.folder).toBe("docs/o?dd");
      expect(found.name).toBe(`a?${odd === "" ? "" : "??"}.md`);
      expect(found.text).toBe("To begin, log in to the ?SAP portal?.");
    } finally {
      hostile.cleanup();
    }
  });
});

describe("a problem", SLOW, () => {
  it("never carries the error's message", async () => {
    control.fail = new TypeError(SECRET);
    const failure = {
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    };
    expect(await find(LOG_IN)).toStrictEqual(failure);
    expect(await read("docs/guides/guide-1.md", "a".repeat(40))).toStrictEqual(
      failure,
    );
  });

  it("is named when there is no repo, or no git", async () => {
    const none = { kind: "failed", problem: "not-a-repo" };
    const request = { folder: outside, file: join(outside, "a.md") };
    const finder = newFinder();
    expect(await finder.find({ ...request, subject: LOG_IN })).toMatchObject(
      none,
    );
    expect(await read("a.md", "a".repeat(40), outside)).toMatchObject(none);
    const noGit = createEvidenceFinder(
      { gitPath: join(outside, "no-git") },
      createFolderTurns(learned),
    );
    const problem = { kind: "failed", problem: "no-git" };
    expect(await noGit.find({ ...request, subject: LOG_IN })).toMatchObject(
      problem,
    );
    expect(
      await noGit.read({ ...request, blob: "a".repeat(40) }),
    ).toMatchObject(problem);
  });

  it("is an unavailable doc for a blob the repo does not have", async () => {
    expect(await read("docs/guides/guide-1.md", "a".repeat(40))).toEqual({
      kind: "unavailable",
    });
  });

  it("gives no own copy of a file outside the repo", async () => {
    const [first] = examplesOf(await find(LOG_IN));
    if (first === undefined) throw new Error("no example");
    const target = join(outside, "secret.md");
    writeFileSync(target, "secret\n");
    chmodSync(target, 0o600);
    // From the repo's root this really is the file outside it.
    const file = `../${basename(outside)}/secret.md`;
    if (dirname(repo.dir) === dirname(outside)) {
      expect(readFileSync(join(repo.dir, file), "utf8")).toBe("secret\n");
    }
    for (const path of [file, target]) {
      expect(await read(path, first.blob)).toMatchObject({
        kind: "read",
        ownCopy: undefined,
      });
    }
  });
});

describe("the order of the work", SLOW, () => {
  it("runs two searches and a check of one folder one after another", async () => {
    const turns = createFolderTurns(learned);
    const finder = createEvidenceFinder(SETUP, turns);
    const checker = createPageChecker(SETUP, turns);
    const file = join(repo.dir, PAGE);
    const first = find(LOG_IN, repo, finder);
    const check = checker.check({
      folder: repo.dir,
      file,
      text: DRIFT,
      count: false,
      whole: false,
    });
    const second = find(LOG_IN, repo, finder);
    await Promise.all([first, check, second]);
    expect(control.events).toEqual([
      "search in",
      "search out",
      "check in",
      "check out",
      "search in",
      "search out",
    ]);
  });

  it("makes a search wait for learning", async () => {
    const { until, release } = gate();
    const search = find(LOG_IN, repo, newFinder({ settled: () => until }));
    // A whole search elsewhere gives the held one every chance to start.
    await find(LOG_IN);
    expect(control.events).toEqual(["search in", "search out"]);
    release();
    await search;
    expect(control.events).toHaveLength(4);
  });

  it("reads a doc while a search is running", async () => {
    const finder = newFinder();
    const [first] = examplesOf(await find(LOG_IN, repo, finder));
    if (first === undefined) throw new Error("no example");
    control.events.length = 0;
    const { until, release } = gate();
    control.hold = until;
    const search = find(LOG_IN, repo, finder);
    await vi.waitFor(() => {
      expect(control.events).toEqual(["search in"]);
    });
    const { file, blob } = first;
    await expect(
      finder.read({ folder: repo.dir, file, blob }),
    ).resolves.toMatchObject({ kind: "read" });
    expect(control.events).toEqual(["search in"]);
    release();
    await search;
  });
});
