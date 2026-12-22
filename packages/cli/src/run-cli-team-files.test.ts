import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoWithDocs } from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function makeRepo(): Promise<TestRepo> {
  const repo = await repoWithDocs();
  repos.push(repo);
  return repo;
}

describe("team files", () => {
  it("exits 2 for a config file that is not valid", async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/config.yaml", "version: 1\ninclude: [unclosed\n");
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain(
      "Tulis can't use .tulis/config.yaml until you fix this:",
    );
  });

  it("warns about an unknown config key and carries on", async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/config.yaml", "version: 1\nbogusKey: 1\n");
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stderr()).toContain('Unknown key "bogusKey" is ignored.');
    expect(run.stdout()).toContain("Tulis read 7 docs");
  });

  it("exits 2 for a variants file that is not valid", async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/variants.yaml", "version: 1\ngroups: [unclosed\n");
    const run = capture(repo.dir);
    expect(await runCli(["report"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain(
      "Tulis can't use .tulis/variants.yaml until you fix this:",
    );
  });

  it("exits 2 for a chosen term that is not one of the group's words", async () => {
    const repo = await makeRepo();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\ngroups:\n  - id: dropdown\n    preferred: menu\n",
    );
    const run = capture(repo.dir);
    expect(await runCli(["report"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain(
      "Tulis can't use .tulis/variants.yaml until you fix this:",
    );
    expect(run.stderr()).toContain(
      `Line 4: groups[1].preferred must be one of this group's words: "dropdown", "drop-down", "drop down".`,
    );
    expect(run.stderr()).not.toContain("menu");
  });

  it("notes a chosen term for an unknown group and carries on", async () => {
    const repo = await makeRepo();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\ngroups:\n  - id: no-such-group\n    preferred: menu\n",
    );
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stderr()).toContain(
      `.tulis/variants.yaml chooses a term for a built-in word group called "no-such-group", but Tulis isn't using a built-in group with that name`,
    );
    expect(run.stdout()).toContain("Tulis read 7 docs");
  });

  it("does not stop for a wrong chosen term in a newer file", async () => {
    const repo = await makeRepo();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 2\ngroups:\n  - id: dropdown\n    preferred: menu\n",
    );
    const run = capture(repo.dir);
    expect(await runCli(["report"], run.io)).toBe(0);
    expect(run.stderr()).toContain("newer version of Tulis");
    expect(run.stderr()).not.toContain("must be one of");
  });

  it("names a disabled group that no seed has, before the summary", async () => {
    const repo = await makeRepo();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\ngroups:\n  - id: no-such-group\n    enabled: false\n",
    );
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stderr()).toContain(
      `.tulis/variants.yaml turns off a word group called "no-such-group", but Tulis has no group with that name`,
    );
    expect(run.stdout()).toContain("Tulis read 7 docs");
  });
});
