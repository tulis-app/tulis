import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setProdBranch } from "./edit-config.js";
import { loadConfig } from "./load-config.js";

/** Runs just before the file is written, after it has been read. */
const control = vi.hoisted((): { beforeWrite: (() => void) | undefined } => ({
  beforeWrite: undefined,
}));

vi.mock("./team-file.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./team-file.js")>();
  return {
    ...real,
    writeTeamFile: (
      ...args: Parameters<typeof real.writeTeamFile>
    ): Promise<void> => {
      control.beforeWrite?.();
      return real.writeTeamFile(...args);
    },
  };
});

const repos: TestRepo[] = [];

afterEach(() => {
  control.beforeWrite = undefined;
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function repoWith(config?: string): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  if (config !== undefined) repo.writeFile(".tulis/config.yaml", config);
  return repo;
}

function configOf(repo: TestRepo): string {
  return readFileSync(join(repo.dir, ".tulis", "config.yaml"), "utf8");
}

describe("setProdBranch", () => {
  it("creates the file", async () => {
    const repo = await repoWith();
    expect(await setProdBranch(repo.dir, "trunk")).toEqual({
      status: "written",
    });
    expect(configOf(repo)).toBe(
      "# Tulis settings. Edit them to fit your docs.\nversion: 1\nprodBranch: trunk\n",
    );
  });

  it("replaces only the branch, keeping comments and order", async () => {
    const before =
      "# Ours\nversion: 1\n# The branch\nprodBranch: main # old\nminDocs: 3\n";
    const repo = await repoWith(before);
    await setProdBranch(repo.dir, "trunk");
    expect(configOf(repo)).toBe(before.replace("main #", "trunk #"));
  });

  it("adds the branch after the version", async () => {
    const repo = await repoWith("version: 1\nminDocs: 3\n");
    await setProdBranch(repo.dir, "main");
    expect(configOf(repo)).toBe("version: 1\nprodBranch: main\nminDocs: 3\n");
  });

  it("keeps CRLF line endings and a byte order mark", async () => {
    const bom = String.fromCodePoint(0xfeff);
    const repo = await repoWith(`${bom}version: 1\r\nprodBranch: main\r\n`);
    await setProdBranch(repo.dir, "trunk");
    expect(configOf(repo)).toBe(`${bom}version: 1\r\nprodBranch: trunk\r\n`);
  });

  it("says so when the branch is already set", async () => {
    const repo = await repoWith("version: 1\nprodBranch: trunk\n");
    expect(await setProdBranch(repo.dir, "trunk")).toEqual({
      status: "already-present",
    });
  });

  const bom = String.fromCodePoint(0xfeff);
  it.each([
    ["document markers", "---\nversion: 1\nprodBranch: main\n...\n"],
    ["double quotes", 'version: 1\nprodBranch: "main"\nminDocs: 3\n'],
    ["single quotes", "version: 1\nprodBranch: 'main'\n"],
    [
      "4-space indents and aligned values",
      "version:    1\nprodBranch: main\nexclude:\n    - a/**\n    - b/**\n",
    ],
    ["a tab after the colon", "version:\t1\nprodBranch:\tmain\n"],
    [
      "a flow list over several lines",
      'version: 1\nprodBranch: main\nexclude: [\n    "a/**",\n    "b/**",\n]\n',
    ],
    [
      "comments everywhere",
      "# top\n\nversion: 1   # one\n  # between\nprodBranch: main    # two\n\n# end\n",
    ],
    ["CRLF and a BOM", `${bom}version: 1\r\nprodBranch: main\r\n`],
    ["no final line break", "version: 1\nprodBranch: main"],
  ])("changes only the branch with %s", async (_name, before) => {
    const repo = await repoWith(before);
    expect(await setProdBranch(repo.dir, "trunk")).toEqual({
      status: "written",
    });
    expect(configOf(repo)).toBe(before.replace("main", "trunk"));
  });

  it.each([
    ["version: 1", "version: 1\nprodBranch: trunk"],
    [
      "version: 1\r\nminDocs: 3\r\n",
      "version: 1\r\nprodBranch: trunk\r\nminDocs: 3\r\n",
    ],
    ["minDocs: 3\n", "prodBranch: trunk\nminDocs: 3\n"],
    ["# only a comment\n", "# only a comment\nprodBranch: trunk\n"],
    ["version: 1\nprodBranch:\n", "version: 1\nprodBranch: trunk\n"],
    [
      "version: 1\nprodBranch: # soon\n",
      "version: 1\nprodBranch: trunk # soon\n",
    ],
  ])("adds a line to %j", async (before, after) => {
    const repo = await repoWith(before);
    await setProdBranch(repo.dir, "trunk");
    expect(configOf(repo)).toBe(after);
  });

  it("puts right a branch that was wrong", async () => {
    const repo = await repoWith("version: 1\nprodBranch: [a]\n");
    expect(await setProdBranch(repo.dir, "trunk")).toEqual({
      status: "written",
    });
    expect((await loadConfig(repo.dir)).config.prodBranch).toBe("trunk");
  });

  it.each(["on", "no", "123", "1.0", "null", "true", "#x", "0x1f", "{a}"])(
    "reads the branch %s back as written",
    async (name) => {
      for (const before of [undefined, "version: 1\nprodBranch: main\n"]) {
        const repo = await repoWith(before);
        await setProdBranch(repo.dir, name);
        expect((await loadConfig(repo.dir)).config.prodBranch).toBe(name);
      }
    },
  );

  it.each(["a: b", "~x", "--output=x", ""])(
    "throws for the name %j before touching anything",
    async (name) => {
      const repo = await repoWith();
      await expect(setProdBranch(repo.dir, name)).rejects.toThrow(TypeError);
      expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
    },
  );

  it.each([
    ["version: [\n", "not valid YAML"],
    ["version: 1\nminDocs: many\n", "has errors"],
    ["version: 99\n", "newer version"],
    ["- a\n", "has errors"],
    ["version: 1\nprodBranch: a\nprodBranch: b\n", "not valid YAML"],
    ["version: 1\n---\nversion: 1\n", "not valid YAML"],
    // The same word is used in another setting.
    ["version: 1\nprodBranch: &b main\nexclude:\n  - *b\n", "safely"],
    ["version: 1\nexclude:\n  - &b main\nprodBranch: *b\n", "safely"],
    ["version: 1\nprodBranch: !!int 12\n", "safely"],
    ["{version: 1, prodBranch: main, minDocs: 3}\n", "safely"],
  ])("refuses %j", async (before, reason) => {
    const repo = await repoWith(before);
    const outcome = await setProdBranch(repo.dir, "trunk");
    expect(outcome.status).toBe("refused");
    expect(outcome.status === "refused" && outcome.reason).toContain(reason);
    expect(configOf(repo)).toBe(before);
  });

  it("refuses when the file changed since it was read", async () => {
    const repo = await repoWith("version: 1\n");
    control.beforeWrite = () => {
      repo.writeFile(".tulis/config.yaml", "version: 1\nminDocs: 2\n");
    };
    expect(await setProdBranch(repo.dir, "trunk")).toMatchObject({
      status: "refused",
    });
    expect(configOf(repo)).toBe("version: 1\nminDocs: 2\n");
  });

  it("refuses a .tulis that is a link", async () => {
    const repo = await repoWith();
    const outside = join(dirname(repo.dir), "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(repo.dir, ".tulis"), "junction");
    expect(await setProdBranch(repo.dir, "trunk")).toMatchObject({
      status: "refused",
    });
    expect(existsSync(join(outside, "config.yaml"))).toBe(false);
  });

  // Windows needs admin rights to link to a file.
  it.skipIf(process.platform === "win32")(
    "refuses a config.yaml that is a link",
    async () => {
      const repo = await repoWith();
      const target = join(dirname(repo.dir), "target.yaml");
      writeFileSync(target, "version: 1\n");
      mkdirSync(join(repo.dir, ".tulis"));
      symlinkSync(target, join(repo.dir, ".tulis", "config.yaml"));
      expect(await setProdBranch(repo.dir, "trunk")).toMatchObject({
        status: "refused",
      });
      expect(readFileSync(target, "utf8")).toBe("version: 1\n");
    },
  );
});
