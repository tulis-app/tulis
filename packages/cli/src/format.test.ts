import { describe, expect, it } from "vitest";
import { formatSeconds, formatSize, shortCommit, shortRef } from "./format.js";

describe("formatSize", () => {
  it("shows bytes under 1,024", () => {
    expect(formatSize(0)).toBe("0 bytes");
    expect(formatSize(1)).toBe("1 byte");
    expect(formatSize(512)).toBe("512 bytes");
    expect(formatSize(1023)).toBe("1,023 bytes");
  });

  it("shows KB under 1 MiB with one decimal and no trailing .0", () => {
    expect(formatSize(1024)).toBe("1 KB");
    expect(formatSize(12800)).toBe("12.5 KB");
    expect(formatSize(1536)).toBe("1.5 KB");
  });

  it("moves to MB when KB would round to 1,024", () => {
    expect(formatSize(1024 * 1024 - 1)).toBe("1 MB");
    expect(formatSize(1024 * 1024 - 1024)).toBe("1,023 KB");
  });

  it("shows MB from 1 MiB", () => {
    expect(formatSize(1024 * 1024)).toBe("1 MB");
    expect(formatSize(Math.round(2.3 * 1024 * 1024))).toBe("2.3 MB");
    expect(formatSize(Math.round(2.35 * 1024 * 1024))).toBe("2.4 MB");
  });
});

describe("formatSeconds", () => {
  it("shows seconds with one decimal, rounded", () => {
    expect(formatSeconds(11300)).toBe("11.3 s");
    expect(formatSeconds(11349)).toBe("11.3 s");
    expect(formatSeconds(11350)).toBe("11.4 s");
    expect(formatSeconds(40)).toBe("0.0 s");
    expect(formatSeconds(0)).toBe("0.0 s");
  });
});

describe("shortRef", () => {
  it("shortens remote and local branch refs", () => {
    expect(shortRef("refs/remotes/origin/main")).toBe("origin/main");
    expect(shortRef("refs/heads/main")).toBe("main");
    expect(shortRef("refs/heads/feature/x")).toBe("feature/x");
  });

  it("leaves anything else as given", () => {
    expect(shortRef("refs/tags/v1")).toBe("refs/tags/v1");
    expect(shortRef("main")).toBe("main");
    expect(shortRef("refs/heads/")).toBe("refs/heads/");
    expect(shortRef("")).toBe("");
  });
});

describe("shortCommit", () => {
  it("keeps the first 7 characters", () => {
    expect(shortCommit("9f2c1e4aabbccddeeff00112233445566778899a")).toBe(
      "9f2c1e4",
    );
    expect(shortCommit("abc")).toBe("abc");
  });
});
