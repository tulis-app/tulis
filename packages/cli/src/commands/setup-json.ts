/** The fields `tulis init` and `tulis clean` print with `--format json`. */
import type { ClearedData, DetectedSetup } from "@tulis/pena";

function setupFields(setup: DetectedSetup) {
  const { prodRef, leftOutMostly, docTypes } = setup;
  return {
    prodBranch: prodRef.branch,
    prodRef: prodRef.ref,
    prodCommit: prodRef.commit,
    docsFolder: setup.docsFolder ?? null,
    docs: setup.docCount,
    leftOut: setup.leftOut,
    leftOutMostly:
      leftOutMostly === undefined
        ? null
        : { folder: leftOutMostly.folder, all: leftOutMostly.all },
    docTypes: {
      from: docTypes.from,
      key: docTypes.key ?? null,
      types: docTypes.types.map(({ type, docs }) => ({ type, docs })),
    },
  };
}

/** `setup` is what was saved, or undefined when the file was already there. */
export function initFields(
  setup: DetectedSetup | undefined,
): Record<string, unknown> {
  return {
    status: setup === undefined ? "already-present" : "written",
    configFile: ".tulis/config.yaml",
    setup: setup === undefined ? null : setupFields(setup),
  };
}

/** `all` is true when the stats were to go too. */
export function cleanFields(
  cleared: ClearedData,
  all: boolean,
): Record<string, unknown> {
  return {
    removed: { cache: cleared.cache, stats: cleared.stats },
    statsKept: cleared.statsKept,
    all,
  };
}
