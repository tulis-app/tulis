import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_FORMAT_VERSION } from "../config/config-types.js";
import {
  writeEditedDocument,
  type TeamFileEditOutcome,
} from "../config/edit-team-file.js";
import { CONFIG_FILE, MAX_CONFIG_BYTES } from "../config/load-config.js";
import { parseYamlDocument } from "../config/parse-yaml.js";
import { includeGlobs, type DetectedSetup } from "./setup-model.js";

const NEW_FILE_TEXT = `# Tulis settings, found by tulis init. Edit them to fit your docs.
version: ${String(CONFIG_FORMAT_VERSION)}
`;

/**
 * True for anything at `.tulis/config.yaml`, a broken file or link included.
 * False when `.tulis` can't be looked into: writeSetup then refuses with a reason.
 */
export async function configFileExists(repoRoot: string): Promise<boolean> {
  try {
    await lstat(join(repoRoot, CONFIG_FILE));
    return true;
  } catch {
    return false;
  }
}

/** Saves the settings as a new `.tulis/config.yaml`. An existing one is left alone. */
export async function writeSetup(
  repoRoot: string,
  setup: DetectedSetup,
): Promise<TeamFileEditOutcome> {
  if (await configFileExists(repoRoot)) {
    return { status: "already-present" };
  }
  const parsed = parseYamlDocument(NEW_FILE_TEXT, {
    maxBytes: MAX_CONFIG_BYTES,
  });
  const { document } = parsed;
  document.set("prodBranch", document.createNode(setup.prodRef.branch));
  if (setup.docsFolder !== undefined) {
    document.set(
      "include",
      document.createNode(includeGlobs(setup.docsFolder)),
    );
  }
  if (setup.docTypes.key !== undefined) {
    document.set(
      "docTypes",
      document.createNode({ frontmatterKey: setup.docTypes.key }),
    );
  }
  return writeEditedDocument(repoRoot, ["config.yaml"], parsed, {
    maxBytes: MAX_CONFIG_BYTES,
    expected: null,
  });
}
