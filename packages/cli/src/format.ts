import { formatCount, formatPlural } from "@tulis/pena";

export { formatCount, formatPlural };

const KIB = 1024;
const MIB = KIB * 1024;

const sizeFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

/** "512 bytes", "12.5 KB", "2.3 MB", "1 MB" (1,024 base). */
export function formatSize(bytes: number): string {
  if (bytes < KIB) {
    return formatPlural(bytes, "byte");
  }
  const kb = sizeFormat.format(bytes / KIB);
  // 1,048,575 bytes rounds to "1,024" KB, which reads better as MB.
  if (bytes < MIB && kb !== "1,024") {
    return `${kb} KB`;
  }
  return `${sizeFormat.format(bytes / MIB)} MB`;
}

/** Seconds with one decimal, rounded: "11.3 s"; 40 ms is "0.0 s". */
export function formatSeconds(ms: number): string {
  return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
}

const REMOTE_PREFIX = "refs/remotes/";
const HEADS_PREFIX = "refs/heads/";

/** "refs/remotes/origin/main" as "origin/main", "refs/heads/main" as "main"; anything else as given. */
export function shortRef(ref: string): string {
  for (const prefix of [REMOTE_PREFIX, HEADS_PREFIX]) {
    if (ref.startsWith(prefix) && ref.length > prefix.length) {
      return ref.slice(prefix.length);
    }
  }
  return ref;
}

/** The first 7 characters of a commit ID. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}
