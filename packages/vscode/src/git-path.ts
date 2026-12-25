// Finds the git program VS Code itself uses. A workspace can't change that
// setting, so a repo can't choose the program.
import { isAbsolute } from "node:path";
import { extensions, type Extension } from "vscode";
import { parseSetup } from "./worker/messages.js";

// Past this Tulis starts without the path, so it can't be held up for good.
const MAX_WAIT_MS = 5000;

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function listedGitExtension(): Extension<unknown> | undefined {
  return extensions.getExtension<unknown>("vscode.git");
}

/**
 * VS Code keeps its git extension off in an untrusted folder, so just after
 * trust is given it may not be listed yet. Never settles if `over` aborts.
 */
function gitExtensionOnceListed(
  over: AbortSignal,
): Promise<Extension<unknown>> {
  return new Promise((found) => {
    const look = (): void => {
      const extension = listedGitExtension();
      if (extension === undefined) return;
      listener.dispose();
      found(extension);
    };
    const listener = extensions.onDidChange(look);
    over.addEventListener("abort", () => {
      listener.dispose();
    });
    // It may have been listed before the listener was in place.
    look();
  });
}

async function askGitExtension(over: AbortSignal): Promise<unknown> {
  // No wait when it is listed already, so it is asked without delay.
  const extension =
    listedGitExtension() ?? (await gitExtensionOnceListed(over));
  const exported: unknown = extension.isActive
    ? extension.exports
    : await extension.activate();
  if (
    !isObject(exported) ||
    !("getAPI" in exported) ||
    typeof exported.getAPI !== "function"
  ) {
    return undefined;
  }
  // Throws when git is switched off in VS Code.
  const api: unknown = Reflect.apply(exported.getAPI, exported, [1]);
  if (!isObject(api) || !("git" in api)) return undefined;
  const { git } = api;
  return isObject(git) && "path" in git ? git.path : undefined;
}

/**
 * Undefined on any problem, and the worker then looks on the PATH.
 * Aborting `closed` ends the wait at once.
 */
export async function findGitPath(
  closed: AbortSignal,
): Promise<string | undefined> {
  // A signal that has already aborted would never say so again.
  if (closed.aborted) return undefined;
  // Aborts when the time is up, when Tulis is closed, and at the end.
  const over = new AbortController();
  const end = (): void => {
    over.abort();
  };
  const ended = new Promise<undefined>((done) => {
    over.signal.addEventListener("abort", () => {
      done(undefined);
    });
  });
  const timer = setTimeout(end, MAX_WAIT_MS);
  closed.addEventListener("abort", end);
  try {
    // The race also takes care of an answer or a rejection that comes late.
    const gitPath = await Promise.race([askGitExtension(over.signal), ended]);
    // The same limits the worker puts on it, or the worker would not start.
    const path = parseSetup({ gitPath })?.gitPath;
    return path !== undefined && isAbsolute(path) ? path : undefined;
  } catch {
    return undefined;
  } finally {
    // Also stops listening if looking for the extension threw.
    end();
    clearTimeout(timer);
    closed.removeEventListener("abort", end);
  }
}
