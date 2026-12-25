import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as BlobReaderModule from "../git/blob-reader.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, GitCommandError } from "../git/git-runner.js";
import { readExampleDoc } from "./flag-evidence.js";
import type { PageCheckRepo } from "./page-session.js";

const reader = vi.hoisted(() => ({
  opened: 0,
  closed: 0,
  failure: undefined as Error | undefined,
}));

vi.mock("../git/blob-reader.js", async (importOriginal) => {
  const original = await importOriginal<typeof BlobReaderModule>();
  return {
    ...original,
    openBlobReader: (
      ...args: Parameters<typeof original.openBlobReader>
    ): ReturnType<typeof original.openBlobReader> => {
      reader.opened += 1;
      const real = original.openBlobReader(...args);
      return {
        read: (id) =>
          reader.failure === undefined
            ? real.read(id)
            : Promise.reject(reader.failure),
        close: async () => {
          reader.closed += 1;
          await real.close();
        },
      };
    },
  };
});

const T = 30_000;
const isWindows = process.platform === "win32";
const TEXT = "# Title\n\nInside the repo.\n";

let repo: TestRepo;
let pageRepo: PageCheckRepo;
let blobId: string;
let outside: string;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: { "docs/a.md": TEXT } });
  blobId = (await repo.git(["rev-parse", "HEAD:docs/a.md"])).trim();
  outside = join(dirname(repo.dir), "outside.md");
  writeFileSync(outside, "Outside the repo.\n");
  pageRepo = {
    root: repo.dir,
    runner: createGitRunner(await findGit(), repo.dir),
    config: DEFAULT_CONFIG,
    groups: [],
  };
}, T);

afterAll(() => {
  repo.cleanup();
});

beforeEach(() => {
  reader.opened = 0;
  reader.closed = 0;
  reader.failure = undefined;
});

function read(
  file: string,
  id = blobId,
  target = pageRepo,
): ReturnType<typeof readExampleDoc> {
  return readExampleDoc({ repo: target, file, blobId: id });
}

const NO_COPY = { text: TEXT, ownCopy: undefined };

describe("readExampleDoc: the file name", () => {
  it("has an own copy for a plain file (control)", async () => {
    await expect(read("docs/a.md")).resolves.toEqual({
      text: TEXT,
      ownCopy: join(repo.dir, "docs", "a.md"),
    });
  });

  it.each([
    "../outside.md",
    "docs/../../outside.md",
    "docs/../docs/a.md",
    "docs\\a.md",
    "C:/docs/a.md",
    "C:docs/a.md",
    "docs//a.md",
    "",
    "docs",
    "docs/a.md/x",
    `docs/a${String.fromCodePoint(0)}.md`,
    `docs/${"a".repeat(300)}.md`,
  ])("gives no own copy for %j", async (file) => {
    await expect(read(file)).resolves.toEqual(NO_COPY);
  });

  // Only a disk that allows ":" in a name can show the refusal.
  it.skipIf(isWindows)(
    "gives no own copy for a drive letter, even as a real folder",
    async () => {
      const folder = join(repo.dir, "C:");
      mkdirSync(folder);
      writeFileSync(join(folder, "a.md"), TEXT);
      await expect(read("C:/a.md")).resolves.toEqual(NO_COPY);
      rmSync(folder, { recursive: true });
    },
  );

  it("gives no own copy for an absolute path", async () => {
    expect(existsSync(outside)).toBe(true);
    await expect(read(outside)).resolves.toEqual(NO_COPY);
    await expect(read(join(repo.dir, "docs", "a.md"))).resolves.toEqual(
      NO_COPY,
    );
    await expect(read("/docs/a.md")).resolves.toEqual(NO_COPY);
  });

  it.skipIf(isWindows)("gives no own copy for a linked file", async () => {
    const link = join(repo.dir, "docs", "link.md");
    symlinkSync(join(repo.dir, "docs", "a.md"), link);
    expect(existsSync(link)).toBe(true);
    await expect(read("docs/link.md")).resolves.toEqual(NO_COPY);
    rmSync(link);
  });

  it("gives no own copy through a linked folder", async () => {
    const elsewhere = join(dirname(repo.dir), "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "a.md"), TEXT);
    symlinkSync(elsewhere, join(repo.dir, "out"), "junction");
    symlinkSync(join(repo.dir, "docs"), join(repo.dir, "in"), "junction");
    expect(existsSync(join(repo.dir, "out", "a.md"))).toBe(true);
    await expect(read("out/a.md")).resolves.toEqual(NO_COPY);
    await expect(read("in/a.md")).resolves.toEqual(NO_COPY);
  });
});

describe("readExampleDoc: the blob", () => {
  it.each(["--help", "HEAD", "", "abc123"])(
    "runs no git for %j",
    async (id) => {
      await expect(read("docs/a.md", id)).resolves.toBeUndefined();
      expect(reader.opened).toBe(0);
    },
  );

  it("refuses an upper case ID that git itself accepts", async () => {
    const upper = blobId.toUpperCase();
    await expect(repo.git(["cat-file", "-p", upper])).resolves.toBe(TEXT);
    await expect(read("docs/a.md", upper)).resolves.toBeUndefined();
    expect(reader.opened).toBe(0);
  });

  it("gives nothing for a tree or a missing object, and closes", async () => {
    const tree = (await repo.git(["rev-parse", "HEAD^{tree}"])).trim();
    await expect(read("docs/a.md", tree)).resolves.toBeUndefined();
    await expect(read("docs/a.md", "0".repeat(40))).resolves.toBeUndefined();
    expect(reader.opened).toBe(2);
    expect(reader.closed).toBe(2);
  });

  it("gives nothing for a blob over the size limit", async () => {
    const size = Buffer.byteLength(TEXT);
    const limited = (maxFileSize: number): PageCheckRepo => ({
      ...pageRepo,
      config: { ...DEFAULT_CONFIG, maxFileSize },
    });
    await expect(
      read("docs/a.md", blobId, limited(size - 1)),
    ).resolves.toBeUndefined();
    await expect(
      read("docs/a.md", blobId, limited(size)),
    ).resolves.toMatchObject({ text: TEXT });
  });

  it("passes on a failure of git itself, and closes", async () => {
    reader.failure = new GitCommandError("cat-file", "timeout", "Stopped.");
    await expect(read("docs/a.md")).rejects.toBe(reader.failure);
    expect(reader.closed).toBe(1);
  });
});
