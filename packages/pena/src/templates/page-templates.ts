import type { PreparedDoc } from "../prepare/prepare-doc.js";
import {
  buildTemplatesWithSlots,
  type PlaceholderAt,
  type SlotSink,
  type TemplateTerms,
} from "./build-templates.js";
import { settleWithProducts, type ProductSpan } from "./count-templates.js";
import type {
  PageSentenceTemplate,
  ProductNames,
  TemplateSlot,
} from "./template-types.js";

/** A product slot from the name words it covers; undefined when the ranges are missing. */
function productSlot(
  span: ProductSpan,
  sink: SlotSink,
): TemplateSlot | undefined {
  const first = sink.nameRanges[span.firstName];
  const last = sink.nameRanges[span.lastName];
  if (first === undefined || last === undefined) return undefined;
  return {
    placeholder: "{PRODUCT}",
    range: { start: first.start, end: last.end },
  };
}

/**
 * True when a {PRODUCT} stands for one hyphenated word ("GitLab-hosted"). The
 * slot covers exactly that word, but another doc's template may spell it as
 * two words, so filling it back could repeat part of it. Such a sentence is
 * not plain.
 */
function hasJoinedProduct(
  products: readonly ProductSpan[],
  sink: SlotSink,
  doc: PreparedDoc,
): boolean {
  return products.some((span) => {
    if (span.firstName !== span.lastName) return false;
    const range = sink.nameRanges[span.firstName];
    return (
      range !== undefined &&
      doc.parsed.source.slice(range.start, range.end).includes("-")
    );
  });
}

/** Placeholders and products in the order they sit in the settled text. */
function orderedSlots(
  placeholders: readonly PlaceholderAt[],
  products: readonly ProductSpan[],
  sink: SlotSink,
): TemplateSlot[] {
  const slots: TemplateSlot[] = [];
  let p = 0;
  let q = 0;
  // Both lists ascend by offset in the unsettled text, and never overlap.
  while (p < placeholders.length || q < products.length) {
    const placeholder = placeholders[p];
    const product = products[q];
    if (
      placeholder !== undefined &&
      (product === undefined || placeholder.at < product.at)
    ) {
      slots.push(placeholder.slot);
      p += 1;
    } else if (product !== undefined) {
      const slot = productSlot(product, sink);
      if (slot !== undefined) slots.push(slot);
      q += 1;
    }
  }
  return slots;
}

/**
 * The page's sentences as settled templates with their slots: the same
 * sentences, in the same order, as buildTemplates, and the same text as
 * settling those with `productNames`.
 */
export function buildPageTemplates(
  doc: PreparedDoc,
  terms: TemplateTerms,
  productNames: ProductNames,
): PageSentenceTemplate[] {
  return buildTemplatesWithSlots(doc, terms).map(({ template, sink }) => {
    const products: ProductSpan[] = [];
    const text = settleWithProducts(template, productNames, products);
    return {
      text,
      plain: sink.plain && !hasJoinedProduct(products, sink, doc),
      line: template[1],
      range: { start: template[3], end: template[4] },
      slots: orderedSlots(sink.placeholders, products, sink),
    };
  });
}
