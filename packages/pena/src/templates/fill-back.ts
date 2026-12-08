import { isPlaceholderKey } from "./template-words.js";
import type { PageSentenceTemplate, TemplateSlot } from "./template-types.js";

/**
 * Gives the text to put in a template placeholder for one of the writer's
 * slots. `atSentenceStart` is true when the placeholder starts the template.
 */
export type SlotValue = (
  slot: TemplateSlot,
  atSentenceStart: boolean,
) => string;

/** One placeholder found in a text: where it sits and what it says. */
interface Found {
  readonly start: number;
  readonly end: number;
  readonly key: string;
}

function isKeyCharacter(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 95 // _
  );
}

/**
 * Every whole placeholder in `text`, left to right, in one pass. The shape is
 * the one isPlaceholderKey accepts: "{", one or more of A-Z 0-9 _, "}".
 */
function findPlaceholders(text: string): Found[] {
  const found: Found[] = [];
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) !== 123) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < text.length && isKeyCharacter(text.charCodeAt(end))) {
      end += 1;
    }
    // end > index + 1 means at least one key character.
    if (end > index + 1 && text.charCodeAt(end) === 125) {
      const key = text.slice(index, end + 1);
      if (isPlaceholderKey(key)) {
        found.push({ start: index, end: end + 1, key });
      }
      index = end + 1;
    } else {
      // The scan stopped at a character that is not part of a key; a "{"
      // there is looked at next, so nothing is read twice.
      index = end;
    }
  }
  return found;
}

/** True when both lists hold the same keys in the same order. */
function sameKeys(found: readonly Found[], slots: readonly TemplateSlot[]) {
  return (
    found.length === slots.length &&
    found.every((item, i) => item.key === slots[i]?.placeholder)
  );
}

/** Index of each key's only position, or undefined when a key repeats. */
function uniqueKeys(items: readonly { readonly key: string }[]) {
  const positions = new Map<string, number>();
  for (const [i, item] of items.entries()) {
    if (positions.has(item.key)) return undefined;
    positions.set(item.key, i);
  }
  return positions;
}

/** For each template placeholder, the slot it takes, or undefined when they don't pair. */
function pairSlots(
  inTemplate: readonly Found[],
  slots: readonly TemplateSlot[],
  reordered: boolean,
): TemplateSlot[] | undefined {
  if (inTemplate.length !== slots.length) return undefined;
  if (!reordered) {
    const paired: TemplateSlot[] = [];
    for (const [i, item] of inTemplate.entries()) {
      const slot = slots[i];
      if (slot?.placeholder !== item.key) return undefined;
      paired.push(slot);
    }
    return paired;
  }
  const slotAt = uniqueKeys(slots.map((s) => ({ key: s.placeholder })));
  if (slotAt === undefined || uniqueKeys(inTemplate) === undefined) {
    return undefined;
  }
  const paired: TemplateSlot[] = [];
  for (const item of inTemplate) {
    const slot = slots[slotAt.get(item.key) ?? -1];
    if (slot === undefined) return undefined;
    paired.push(slot);
  }
  return paired;
}

/**
 * The common template `templateText` with every placeholder filled from the
 * writer's sentence, or undefined when the placeholders can't be paired.
 * The values are inserted as they are, in one pass, never searched again.
 */
export function fillBackTemplate(
  templateText: string,
  sentence: PageSentenceTemplate,
  reordered: boolean,
  valueFor: SlotValue,
): string | undefined {
  if (!sameKeys(findPlaceholders(sentence.text), sentence.slots)) {
    return undefined;
  }
  const inTemplate = findPlaceholders(templateText);
  const paired = pairSlots(inTemplate, sentence.slots, reordered);
  if (paired === undefined) return undefined;
  const parts: string[] = [];
  let copied = 0;
  for (const [i, item] of inTemplate.entries()) {
    const slot = paired[i];
    if (slot === undefined) return undefined;
    parts.push(
      templateText.slice(copied, item.start),
      valueFor(slot, item.start === 0),
    );
    copied = item.end;
  }
  parts.push(templateText.slice(copied));
  return parts.join("");
}
