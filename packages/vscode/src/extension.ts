// What VS Code loads to start Tulis.
import {
  commands,
  window,
  type Extension,
  type ExtensionContext,
} from "vscode";

/** The parts of VS Code's context that starting up needs. */
export type StartContext = Pick<ExtensionContext, "subscriptions"> & {
  readonly extension: Pick<Extension<unknown>, "packageJSON">;
};

// A version number is short and holds no spaces or line breaks.
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;

function versionOf(manifest: unknown): string {
  if (
    typeof manifest === "object" &&
    manifest !== null &&
    "version" in manifest &&
    typeof manifest.version === "string" &&
    VERSION.test(manifest.version)
  ) {
    return manifest.version;
  }
  return "(unknown version)";
}

export function activate(context: StartContext): void {
  const log = window.createOutputChannel("Tulis", { log: true });
  context.subscriptions.push(
    log,
    commands.registerCommand("tulis.showLog", () => {
      log.show();
    }),
  );
  log.info(`Tulis ${versionOf(context.extension.packageJSON)} started`);
}
