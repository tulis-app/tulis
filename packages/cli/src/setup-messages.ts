/** The wording of `tulis init` and `tulis clean`. */
import { toSafeText, type ClearedData, type DetectedSetup } from "@tulis/pena";
import { formatCount, formatPlural } from "./format.js";
import { labelledLines } from "./layout.js";
import { REF_OPTIONS } from "./messages.js";
import { PLAIN_STYLE, type Style } from "./style.js";

/** The value column starts where it does for the widest label and one space. */
const LABEL_WIDTH = 12;
/** How many doc types are named before the rest are counted. */
const TYPES_SHOWN = 3;

function safe(text: string): string {
  return toSafeText(text, REF_OPTIONS);
}

export function alreadySetUpMessage(): string {
  return "Already set up: .tulis/config.yaml exists. Nothing changed.";
}

export function unclearProdBranchMessage(): string {
  return "Can't tell which branch is prod. Set prodBranch in .tulis/config.yaml.";
}

export function setupNotSavedMessage(reason: string): string {
  const text = safe(reason);
  const trimmed = text.endsWith(".") ? text.slice(0, -1) : text;
  return `Not saved: can't write .tulis/config.yaml (${trimmed}).`;
}

function docsFolderText(setup: DetectedSetup): string {
  const folder =
    setup.docsFolder === undefined ? "whole repo" : safe(setup.docsFolder);
  return `${folder} (${formatPlural(setup.docCount, "page")})`;
}

function leftOutText({ leftOut, leftOutMostly }: DetectedSetup): string {
  const pages = formatPlural(leftOut, "page");
  if (leftOutMostly === undefined) {
    return pages;
  }
  const most = leftOutMostly.all ? "" : "most ";
  return `${pages}, ${most}in ${safe(leftOutMostly.folder)}`;
}

function docTypesText({ docTypes }: DetectedSetup): string {
  if (docTypes.from === "none") {
    return "none found";
  }
  const source =
    docTypes.from === "folders" ? "folders" : safe(docTypes.key ?? "");
  const names = docTypes.types
    .slice(0, TYPES_SHOWN)
    .map(({ type }) => safe(type))
    .join(", ");
  const others = docTypes.types.length - TYPES_SHOWN;
  const more = others > 0 ? ` + ${formatCount(others)} more` : "";
  return `from ${source}: ${names}${more}`;
}

/** What `tulis init` prints after it saves the settings. */
export function setupSavedLines(
  setup: DetectedSetup,
  style: Style = PLAIN_STYLE,
): string[] {
  const row = (label: string, text: string) => ({
    label: { text: label, paint: style.dim },
    values: [{ text }],
  });
  return [
    style.bold("Saved .tulis/config.yaml"),
    "",
    ...labelledLines(
      [
        row("Prod branch", safe(setup.prodRef.branch)),
        row("Docs folder", docsFolderText(setup)),
        ...(setup.leftOut === 0 ? [] : [row("Left out", leftOutText(setup))]),
        row("Doc types", docTypesText(setup)),
      ],
      { labelWidth: LABEL_WIDTH },
    ),
    "",
    `Wrong? Edit .tulis/config.yaml. Next: ${style.accent("tulis report")}`,
  ];
}

/** What `tulis clean` prints. `all` is true when the stats were to go too. */
export function cleanedMessage(cleared: ClearedData, all: boolean): string {
  const { cache, stats, statsKept } = cleared;
  const kept = statsKept ? " Your stats are kept." : "";
  if (cache) {
    return all && stats
      ? "Cleared the cache and your stats."
      : `Cleared the cache.${kept}`;
  }
  return stats ? "Cleared your stats." : `Nothing to clear.${kept}`;
}
