// Test-only helper. Never import it from product code.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempFolders {
  /** Makes a new empty folder and returns its real path. */
  make(): string;
  /** Removes every folder made so far. Call it in `afterEach` or `afterAll`. */
  removeAll(): void;
}

/**
 * Temp folders for one test file. Real paths matter: on macOS the temp folder
 * sits behind a link (`/var` to `/private/var`), and the path checks under
 * test resolve links.
 */
export function createTempFolders(prefix: string): TempFolders {
  const folders: string[] = [];
  return {
    make() {
      const folder = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
      folders.push(folder);
      return folder;
    },
    removeAll() {
      for (const folder of folders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}
