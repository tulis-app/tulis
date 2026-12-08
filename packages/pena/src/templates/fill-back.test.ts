import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createTemplateTerms } from "./build-templates.js";
import { fillBackTemplate, type SlotValue } from "./fill-back.js";
import { buildPageTemplates } from "./page-templates.js";
import type { PageSentenceTemplate, TemplateSlot } from "./template-types.js";

const logIn: VariantGroup = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "team",
};

function sentenceOf(text: string): {
  readonly source: string;
  readonly sentence: PageSentenceTemplate;
} {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") throw new Error("expected a prepared doc");
  const [sentence] = buildPageTemplates(
    doc,
    createTemplateTerms([logIn]),
    new Set(["sap"]),
  );
  if (sentence === undefined) throw new Error("expected a sentence");
  return { source: doc.parsed.source, sentence };
}

function slice(source: string): SlotValue {
  return (slot) => source.slice(slot.range.start, slot.range.end);
}

function fake(placeholders: readonly string[]): PageSentenceTemplate {
  return {
    text: placeholders.join(" and "),
    line: 1,
    plain: true,
    range: { start: 0, end: 10 },
    slots: placeholders.map((placeholder, i) => ({
      placeholder,
      range: { start: i * 10, end: i * 10 + 5 },
    })),
  };
}

const value: SlotValue = (slot) => "<" + String(slot.range.start) + ">";

describe("fillBackTemplate", () => {
  it("fills the worked example with the writer's own words", () => {
    const { source, sentence } = sentenceOf(
      "login to the SAP portal to begin\n",
    );
    expect(
      fillBackTemplate(
        "To begin, {LOG_IN} to the {PRODUCT} portal.",
        sentence,
        true,
        slice(source),
      ),
    ).toBe("To begin, login to the SAP portal.");
  });

  it("keeps Markdown in the slices", () => {
    const { source, sentence } = sentenceOf(
      "Click **Save** and run `kubectl` to finish.\n",
    );
    expect(
      fillBackTemplate(
        "To finish, click {UI} and run {CODE}.",
        sentence,
        false,
        slice(source),
      ),
    ).toBe("To finish, click **Save** and run `kubectl`.");
  });

  it("passes atSentenceStart only for a placeholder at index 0", () => {
    const seen: [string, boolean][] = [];
    const record: SlotValue = (slot, atStart) => {
      seen.push([slot.placeholder, atStart]);
      return "x";
    };
    fillBackTemplate("{A} then {B}", fake(["{A}", "{B}"]), false, record);
    expect(seen).toEqual([
      ["{A}", true],
      ["{B}", false],
    ]);
    seen.length = 0;
    fillBackTemplate(" {A} then {B}", fake(["{A}", "{B}"]), false, record);
    expect(seen.map((s) => s[1])).toEqual([false, false]);
  });

  it("pairs two {UI} slots by order without a reorder", () => {
    const result = fillBackTemplate(
      "Press {UI} then {UI}.",
      fake(["{UI}", "{UI}"]),
      false,
      value,
    );
    expect(result).toBe("Press <0> then <10>.");
  });

  it("pairs by placeholder text with a reorder", () => {
    const result = fillBackTemplate(
      "Use {CODE} in {UI}.",
      fake(["{UI}", "{CODE}"]),
      true,
      value,
    );
    expect(result).toBe("Use <10> in <0>.");
  });

  it("gives undefined for a reorder with a repeated placeholder", () => {
    expect(
      fillBackTemplate("{UI} and {UI}", fake(["{UI}", "{UI}"]), true, value),
    ).toBeUndefined();
    expect(
      fillBackTemplate("{UI} and {CODE}", fake(["{UI}", "{UI}"]), true, value),
    ).toBeUndefined();
  });

  it("gives undefined when the counts or the strings differ", () => {
    expect(
      fillBackTemplate("{UI} and {CODE}", fake(["{UI}"]), false, value),
    ).toBeUndefined();
    expect(
      fillBackTemplate("{UI}", fake(["{UI}", "{CODE}"]), false, value),
    ).toBeUndefined();
    expect(
      fillBackTemplate(
        "{UI} and {CODE}",
        fake(["{CODE}", "{UI}"]),
        false,
        value,
      ),
    ).toBeUndefined();
    expect(
      fillBackTemplate(
        "{UI} and {CODE}",
        fake(["{UI}", "{PRODUCT}"]),
        true,
        value,
      ),
    ).toBeUndefined();
  });

  it("gives undefined when the sentence text and its slots disagree", () => {
    const sentence: PageSentenceTemplate = {
      ...fake(["{UI}"]),
      text: "Press {UI} and {CODE}",
    };
    expect(fillBackTemplate("{UI}", sentence, false, value)).toBeUndefined();
  });

  it("returns the template unchanged when it has no placeholders", () => {
    const sentence: PageSentenceTemplate = {
      text: "Plain words here now.",
      line: 1,
      plain: true,
      range: { start: 0, end: 21 },
      slots: [],
    };
    expect(fillBackTemplate("Other plain words.", sentence, false, value)).toBe(
      "Other plain words.",
    );
  });

  it("only counts whole placeholders of capitals, digits and underscores", () => {
    const sentence = fake(["{UI}"]);
    // {ui}, {} and {A B} are plain text, so only {UI} pairs.
    expect(
      fillBackTemplate("{ui} {} {A B} {UI} {A1_B}", sentence, false, value),
    ).toBeUndefined();
    expect(fillBackTemplate("{ui} {} {A B} {UI}", sentence, false, value)).toBe(
      "{ui} {} {A B} <0>",
    );
  });

  it("passes the slot to the callback", () => {
    const slots: TemplateSlot[] = [];
    const sentence = fake(["{UI}"]);
    fillBackTemplate("{UI}", sentence, false, (slot) => {
      slots.push(slot);
      return "";
    });
    expect(slots).toEqual(sentence.slots);
  });
});
