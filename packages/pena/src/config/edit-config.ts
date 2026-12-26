import { Scalar, isMap } from "yaml";
import { checkConfig } from "./check-config.js";
import { CONFIG_FORMAT_VERSION } from "./config-types.js";
import {
  UNSAFE_REASON,
  refused,
  writeEditedDocument,
  writeText,
} from "./edit-team-file.js";
import type { TeamFileEditOutcome } from "./edit-team-file.js";
import { spliceYaml } from "./splice-yaml.js";
import { MAX_CONFIG_BYTES } from "./load-config.js";
import { YamlParseError, parseYamlDocument } from "./parse-yaml.js";
import type { ParsedYamlDocument } from "./parse-yaml.js";
import { TeamFileError, readTeamFile } from "./team-file.js";
import type { TeamFileRead } from "./team-file.js";
import { isValidBranchName } from "../git/ref-name.js";

const KEY = "prodBranch";

/** What a file looks like when Tulis creates it. */
const NEW_FILE_TEXT = `# Tulis settings. Edit them to fit your docs.
version: ${String(CONFIG_FORMAT_VERSION)}
`;

const NOT_YAML_REASON = "The file is not valid YAML, so Tulis won't change it.";
const ERRORS_REASON =
  "The file has errors, so Tulis won't change it. Fix them first.";
const NEWER_REASON =
  "The file was made by a newer version of Tulis, so this version won't change it. Please upgrade Tulis.";

/** The reason the file must not be changed, or undefined when it can be. */
function blockedReason(parsed: ParsedYamlDocument): string | undefined {
  const result = checkConfig(parsed.value, parsed.lineOf);
  if (
    result.fileVersion !== undefined &&
    result.fileVersion > CONFIG_FORMAT_VERSION
  ) {
    return NEWER_REASON;
  }
  // A mistake in the branch itself is what this change puts right.
  return result.errors.some((issue) => issue.key !== KEY)
    ? ERRORS_REASON
    : undefined;
}

/**
 * Sets the main branch in `.tulis/config.yaml`, keeping the rest of the file as
 * it is, or creates the file. Throws TypeError for a name that is not a branch
 * name, before anything is read.
 */
export async function setProdBranch(
  repoRoot: string,
  branch: string,
): Promise<TeamFileEditOutcome> {
  if (!isValidBranchName(branch)) {
    throw new TypeError("That is not a valid branch name.");
  }

  let read: TeamFileRead;
  let parsed: ParsedYamlDocument;
  try {
    read = await readTeamFile(repoRoot, ["config.yaml"], MAX_CONFIG_BYTES);
    parsed = parseYamlDocument(
      read.kind === "missing" ? NEW_FILE_TEXT : read.text,
      { maxBytes: MAX_CONFIG_BYTES },
    );
  } catch (error) {
    if (error instanceof TeamFileError) {
      return refused(error.reason);
    }
    if (error instanceof YamlParseError) {
      return refused(NOT_YAML_REASON);
    }
    throw error;
  }

  const blocked = blockedReason(parsed);
  if (blocked !== undefined) {
    return refused(blocked);
  }
  if (read.kind === "missing") {
    parsed.document.set(KEY, new Scalar(branch));
    return writeEditedDocument(repoRoot, ["config.yaml"], parsed, {
      maxBytes: MAX_CONFIG_BYTES,
      expected: null,
    });
  }
  const { contents } = parsed.document;
  if (contents !== null && !isMap(contents)) {
    return refused(UNSAFE_REASON);
  }
  if (parsed.document.get(KEY) === branch) {
    return { status: "already-present" };
  }
  const text = spliceYaml(
    read.text,
    parsed.document.has(KEY)
      ? { kind: "set", path: [KEY], value: branch }
      : {
          kind: "add",
          path: [],
          key: KEY,
          value: branch,
          ...(contents === null ? {} : { after: "version" }),
        },
    MAX_CONFIG_BYTES,
  );
  if (text === undefined) {
    return refused(UNSAFE_REASON);
  }
  return writeText(repoRoot, ["config.yaml"], text, {
    maxBytes: MAX_CONFIG_BYTES,
    expected: read.text,
  });
}
