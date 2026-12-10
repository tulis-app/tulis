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
