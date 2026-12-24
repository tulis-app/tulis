import { execFileSync } from "node:child_process";

/**
 * True when the git on PATH is this version or newer. For tests whose answer
 * depends on what git itself can do. Never use it to skip a check of Tulis.
 */
export function isGitAtLeast(major: number, minor: number): boolean {
  const output = execFileSync("git", ["--version"], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  const match = /^git version (\d+)\.(\d+)/.exec(output);
  if (match === null) {
    throw new Error("Could not read the git version");
  }
  const found = Number(match[1]);
  return found > major || (found === major && Number(match[2]) >= minor);
}
