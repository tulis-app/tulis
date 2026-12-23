import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempFolders } from "../test-support/temp-folders.js";
import { removeFile, removeFolderTree, writeFileAtomic } from "./safe-file.js";
import { SafePathError } from "./safe-path.js";

type Call = "unlink" | "rm" | "rename";

interface Lock {
  readonly call: Call;
  readonly code: string;
  /** Refusals still to give. */
  left: number;
  /** Runs at a refusal: what another process does during the wait. */
  readonly meanwhile?: () => void;
}

const hooks = vi.hoisted(() => ({
  lock: undefined as Lock | undefined,
  tries: 0,
}));

// Lets a test act as another program holding a file open.
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const refuse = (call: Call): void => {
    const lock = hooks.lock;
    if (lock?.call !== call) return;
    hooks.tries += 1;
    if (lock.left > 0) {
      lock.left -= 1;
      lock.meanwhile?.();
      throw Object.assign(new Error("locked"), { code: lock.code });
    }
  };
  return {
    ...original,
    unlink: async (path: string) => {
      refuse("unlink");
      await original.unlink(path);
    },
    rm: async (...args: Parameters<typeof original.rm>) => {
      refuse("rm");
      await original.rm(...args);
    },
    rename: async (from: string, to: string) => {
      refuse("rename");
      await original.rename(from, to);
    },
  };
});

const temp = createTempFolders("tulis-locked-");

afterEach(() => {
  hooks.lock = undefined;
  hooks.tries = 0;
  temp.removeAll();
});

const FILE = ["a", "b", "f.json"];
const TREE = ["a", "b"];

function folder(): string {
  const root = temp.make();
  mkdirSync(join(root, "a", "b"), { recursive: true });
  writeFileSync(join(root, ...FILE), "x");
  return root;
}

function lock(
  call: Call,
  code: string,
  left: number,
  meanwhile?: () => void,
): void {
  hooks.lock = { call, code, left, ...(meanwhile && { meanwhile }) };
}

describe.each(["EPERM", "EBUSY"])("deleting while locked (%s)", (code) => {
  it.each([1, 3])("removes a file refused %i times", async (times) => {
    const root = folder();
    lock("unlink", code, times);
    expect(await removeFile(root, FILE)).toBe(true);
    expect(hooks.tries).toBe(times + 1);
    expect(existsSync(join(root, ...FILE))).toBe(false);
  });

  it.each([1, 3])("removes a folder refused %i times", async (times) => {
    const root = folder();
    lock("rm", code, times);
    await removeFolderTree(root, TREE);
    expect(hooks.tries).toBe(times + 1);
    expect(existsSync(join(root, ...TREE))).toBe(false);
  });

  it("gives up on a file after 4 tries", async () => {
    const root = folder();
    lock("unlink", code, Infinity);
    await expect(removeFile(root, FILE)).rejects.toMatchObject({ code });
    expect(hooks.tries).toBe(4);
    expect(existsSync(join(root, ...FILE))).toBe(true);
  });

  it("gives up on a folder after 4 tries", async () => {
    const root = folder();
    lock("rm", code, Infinity);
    await expect(removeFolderTree(root, TREE)).rejects.toMatchObject({ code });
    expect(hooks.tries).toBe(4);
    expect(existsSync(join(root, ...FILE))).toBe(true);
  });
});

describe("deleting after a refusal", () => {
  it("throws another error at once", async () => {
    const root = folder();
    lock("unlink", "EACCES", Infinity);
    await expect(removeFile(root, FILE)).rejects.toMatchObject({
      code: "EACCES",
    });
    expect(hooks.tries).toBe(1);
  });

  it("returns false when the file goes during the wait", async () => {
    const root = folder();
    lock("unlink", "EPERM", 1, () => {
      rmSync(join(root, ...FILE));
    });
    expect(await removeFile(root, FILE)).toBe(false);
  });
});

describe("a link that appears during the wait", () => {
  /** Holds the names that a delete through a link would reach. */
  function makeOutside(): string {
    const outside = temp.make();
    mkdirSync(join(outside, "b"));
    writeFileSync(join(outside, "f.json"), "KEEP");
    writeFileSync(join(outside, "b", "f.json"), "KEEP");
    return outside;
  }

  function replaceWithLink(path: string, outside: string): void {
    renameSync(path, join(dirname(path), "moved"));
    symlinkSync(outside, path, "junction");
  }

  function expectUntouched(outside: string): void {
    expect(readdirSync(outside).sort()).toEqual(["b", "f.json"]);
    expect(readFileSync(join(outside, "f.json"), "utf8")).toBe("KEEP");
    expect(readFileSync(join(outside, "b", "f.json"), "utf8")).toBe("KEEP");
  }

  it.each([
    { at: ["a"], problem: "not-a-real-folder" },
    { at: ["a", "b"], problem: "not-a-real-folder" },
    { at: FILE, problem: "not-a-file" },
  ])("is refused by removeFile at $at", async ({ at, problem }) => {
    const root = folder();
    const outside = makeOutside();
    lock("unlink", "EPERM", 1, () => {
      replaceWithLink(join(root, ...at), outside);
    });
    const failure = removeFile(root, FILE);
    await expect(failure).rejects.toThrow(SafePathError);
    await expect(failure).rejects.toMatchObject({ problem });
    expect(hooks.tries).toBe(1);
    expectUntouched(outside);
  });

  it.each([{ at: ["a"] }, { at: TREE }])(
    "is refused by removeFolderTree at $at",
    async ({ at }) => {
      const root = folder();
      const outside = makeOutside();
      lock("rm", "EPERM", 1, () => {
        replaceWithLink(join(root, ...at), outside);
      });
      const failure = removeFolderTree(root, TREE);
      await expect(failure).rejects.toThrow(SafePathError);
      await expect(failure).rejects.toMatchObject({
        problem: "not-a-real-folder",
      });
      expect(hooks.tries).toBe(1);
      expectUntouched(outside);
    },
  );
});

describe("saving while locked", () => {
  const save = (root: string): Promise<void> =>
    writeFileAtomic(root, "f.json", "new", 0o600, { durable: false });

  it("saves after one refused rename", async () => {
    const root = temp.make();
    lock("rename", "EPERM", 1);
    await save(root);
    expect(hooks.tries).toBe(2);
    expect(readdirSync(root)).toEqual(["f.json"]);
    expect(readFileSync(join(root, "f.json"), "utf8")).toBe("new");
  });

  it("gives up after 4 tries and leaves no temp file", async () => {
    const root = temp.make();
    lock("rename", "EPERM", Infinity);
    await expect(save(root)).rejects.toMatchObject({ code: "EPERM" });
    expect(hooks.tries).toBe(4);
    expect(readdirSync(root)).toEqual([]);
  });
});
