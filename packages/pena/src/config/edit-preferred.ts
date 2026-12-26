/**
 * Writes, or takes back, the word a team chose for a word group, changing only
 * the lines of `.tulis/variants.yaml` that have to change.
 */
import { isDeepStrictEqual } from "node:util";
import { isAlias, isNode, visit } from "yaml";
import { loadSeedGroups } from "../terms/seed-groups.js";
import {
  resolveVariantGroups,
  type ResolvedGroups,
} from "../terms/resolve-groups.js";
import { checkVariants, findListedWord } from "./check-variants.js";
import { UNSAFE_REASON, refused, writeText } from "./edit-team-file.js";
import type { TeamFileEditOutcome } from "./edit-team-file.js";
import { NEW_FILE_TEXT } from "./edit-variants.js";
import {
  MAX_VARIANTS_BYTES,
  readVariantsFile,
  type VariantsFile,
} from "./load-variants.js";
import { parseYaml, parseYamlDocument } from "./parse-yaml.js";
import type { ParsedYamlDocument } from "./parse-yaml.js";
import { spliceYaml, type YamlChange } from "./splice-yaml.js";
import { TeamFileUseError } from "./team-issue.js";
import type { TeamVariants, VariantGroup } from "./variants-types.js";

const NOT_A_CHOICE = "That word can't be chosen for this group.";

/** True when any part of the file is tied to another by an anchor or alias. */
function hasTies({ document }: ParsedYamlDocument): boolean {
  let tied = false;
  visit(document, (_key, node) => {
    if (isAlias(node) || (isNode(node) && "anchor" in node && node.anchor)) {
      tied = true;
    }
  });
  return tied;
}

type Entry = Readonly<Record<string, unknown>>;

function isEntry(value: unknown): value is Entry {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The team's entries, as plain data; undefined when the list has another shape. */
function entriesOf(value: unknown): readonly unknown[] | undefined {
  if (value === null) return [];
  if (!isEntry(value)) return undefined;
  const groups = value["groups"] ?? [];
  return Array.isArray(groups) ? (groups as readonly unknown[]) : undefined;
}

/** A group without its choice, or with this one. */
function withChoice(
  group: VariantGroup,
  word: string | undefined,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...group };
  delete copy["preferred"];
  if (word !== undefined) copy["preferred"] = word;
  return copy;
}

/**
 * True when the new text gives the wanted choice for this group, the same
 * groups otherwise, and no new mistake.
 */
function gives(
  text: string,
  seeds: readonly VariantGroup[],
  before: ResolvedGroups,
  groupId: string,
  word: string | undefined,
): boolean {
  const parsed = parseYaml(text.replace(/^\uFEFF/, ""), {
    maxBytes: MAX_VARIANTS_BYTES,
  });
  const check = checkVariants(parsed.value, parsed.lineOf);
  if (check.errors.length > 0) return false;
  const after = resolveVariantGroups(seeds, check.variants);
  const wanted = before.groups.map((group) =>
    group.id === groupId ? withChoice(group, word) : { ...group },
  );
  return (
    isDeepStrictEqual(
      after.groups.map((group) => ({ ...group })),
      wanted,
    ) &&
    after.preferenceErrors.every((error) =>
      before.preferenceErrors.some(({ message }) => message === error.message),
    )
  );
}

interface Plan {
  readonly change: YamlChange;
  /** Tried when the first change can't be made. */
  readonly instead?: YamlChange;
  /** The word, spelled as the group has it. */
  readonly word: string | undefined;
}

/** The change to make, or what to answer without one. */
function plan(
  entries: readonly unknown[],
  team: TeamVariants,
  before: ResolvedGroups,
  groupId: string,
  word: string | undefined,
): Plan | TeamFileEditOutcome {
  const at = entries.flatMap((entry, index) =>
    isEntry(entry) && entry["id"] === groupId ? [index] : [],
  );
  if (at.length > 1) return refused(UNSAFE_REASON);
  const [index] = at;
  const entry = index === undefined ? undefined : entries[index];
  const chosen = isEntry(entry) ? entry["preferred"] : undefined;

  if (word === undefined) {
    if (!isEntry(entry) || chosen === undefined) {
      return { status: "already-present" };
    }
    // An entry that holds nothing but the choice goes with it.
    const short = Object.keys(entry).every(
      (key) => key === "id" || key === "preferred",
    );
    if (!short) {
      return {
        change: { kind: "remove", path: ["groups", index ?? 0, "preferred"] },
        word,
      };
    }
    const own: YamlChange = { kind: "remove", path: ["groups", index ?? 0] };
    // The key goes with its only entry, unless a comment stands in between.
    return entries.length === 1
      ? { change: { kind: "remove", path: ["groups"] }, instead: own, word }
      : { change: own, word };
  }

  const group = before.groups.find(({ id }) => id === groupId);
  if (group?.kind !== "synonym") return refused(NOT_A_CHOICE);
  const spelled = findListedWord(group.variants, word);
  if (spelled === undefined) return refused(NOT_A_CHOICE);
  if (index === undefined) {
    // Only a built-in group can be given a choice from outside its entry.
    if (team.groups.some(({ id }) => id === groupId)) {
      return refused(UNSAFE_REASON);
    }
    return {
      change: {
        kind: "append",
        key: "groups",
        entry: [
          ["id", groupId],
          ["preferred", spelled],
        ],
      },
      word: spelled,
    };
  }
  if (chosen === spelled) return { status: "already-present" };
  const path = ["groups", index];
  return {
    change:
      chosen === undefined
        ? { kind: "add", path, key: "preferred", value: spelled }
        : { kind: "set", path: [...path, "preferred"], value: spelled },
    word: spelled,
  };
}

/**
 * Sets the term the team chose for a group to `word`, or takes the choice back
 * when `word` is undefined.
 */
export async function setPreferredTerm(
  repoRoot: string,
  groupId: string,
  word: string | undefined,
): Promise<TeamFileEditOutcome> {
  let file: VariantsFile;
  try {
    file = await readVariantsFile(repoRoot);
  } catch (error) {
    if (error instanceof TeamFileUseError) {
      return refused(error.issues[0]?.message ?? UNSAFE_REASON);
    }
    throw error;
  }
  if (file.writeBlocked !== undefined) return refused(file.writeBlocked);

  const text = file.text ?? NEW_FILE_TEXT;
  const parsed =
    file.parsed ??
    parseYamlDocument(NEW_FILE_TEXT, { maxBytes: MAX_VARIANTS_BYTES });
  const entries = entriesOf(parsed.value);
  if (entries === undefined || hasTies(parsed)) return refused(UNSAFE_REASON);

  const seeds = await loadSeedGroups();
  const team = file.check.variants;
  const before = resolveVariantGroups(seeds, team);
  const planned = plan(entries, team, before, groupId, word);
  if ("status" in planned) return planned;

  const next =
    spliceYaml(text, planned.change, MAX_VARIANTS_BYTES) ??
    (planned.instead === undefined
      ? undefined
      : spliceYaml(text, planned.instead, MAX_VARIANTS_BYTES));
  if (
    next === undefined ||
    !gives(next, seeds, before, groupId, planned.word)
  ) {
    return refused(UNSAFE_REASON);
  }
  return writeText(repoRoot, ["variants.yaml"], next, {
    maxBytes: MAX_VARIANTS_BYTES,
    expected: file.text,
  });
}
