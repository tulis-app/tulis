import { createHash } from "node:crypto";
import { properNounKey } from "../headings/heading-case.js";
import {
  MAX_SAVED_TEMPLATES,
  MAX_SAVED_TEMPLATE_TYPE_ROWS,
  MIN_SAVED_TEMPLATE_DOCS,
} from "./template-types.js";
import type {
  ProductNames,
  StoredTemplate,
  TemplateCount,
  TemplateCounts,
  TemplateDoc,
} from "./template-types.js";

const PRODUCT = "{PRODUCT}";

/** One {PRODUCT} made by settling: where it starts in the unsettled text, and which name pairs it covers. */
export interface ProductSpan {
  readonly at: number;
  readonly firstName: number;
  lastName: number;
}

/** The template's final text: name words that are product names become {PRODUCT}. */
export function settleTemplate(
  template: StoredTemplate,
  productNames: ProductNames,
): string {
  return settleWithProducts(template, productNames, undefined);
}

/**
 * settleTemplate, and when `products` is given, one entry for each {PRODUCT}
 * made, in order. Name pair `n` is names[2n] and names[2n + 1].
 */
export function settleWithProducts(
  template: StoredTemplate,
  productNames: ProductNames,
  products: ProductSpan[] | undefined,
): string {
  const text = template[0];
  const names = template[2];
  const parts: string[] = [];
  // Text before this offset is already copied or dropped.
  let copied = 0;
  // End of the last name pair looked at, so pairs stay ascending.
  let previousEnd = 0;
  // End of the last word turned into {PRODUCT}, or -1.
  let productEnd = -1;
  for (let index = 0; index + 1 < names.length; index += 2) {
    const start = names[index];
    const end = names[index + 1];
    if (
      start === undefined ||
      end === undefined ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < previousEnd ||
      end <= start ||
      end > text.length
    ) {
      continue;
    }
    previousEnd = end;
    if (!productNames.has(properNounKey(text.slice(start, end)))) continue;
    const pair = index / 2;
    const last = products?.[products.length - 1];
    if (productEnd === start - 1 && text[productEnd] === " ") {
      // Exactly one space after a product word: one {PRODUCT} for both.
      copied = end;
      if (last !== undefined) last.lastName = pair;
    } else {
      parts.push(text.slice(copied, start), PRODUCT);
      copied = end;
      products?.push({ at: start, firstName: pair, lastName: pair });
    }
    productEnd = end;
  }
  if (copied === 0 && parts.length === 0) return text;
  parts.push(text.slice(copied));
  return parts.join("");
}

/** SHA-256 of the UTF-8 text, 64 lower-case hex characters. */
export function templateHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface Tally {
  readonly text: string;
  uses: number;
  docs: number;
  /** Index of the last doc counted, so a doc counts once. */
  lastDoc: number;
}

type Scope = Map<string, Tally>;

function addUse(scope: Scope, hash: string, text: string, doc: number): void {
  let tally = scope.get(hash);
  if (tally === undefined) {
    tally = { text, uses: 0, docs: 0, lastDoc: -1 };
    scope.set(hash, tally);
  }
  tally.uses += 1;
  if (tally.lastDoc !== doc) {
    tally.lastDoc = doc;
    tally.docs += 1;
  }
}

function compareKeys(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** The kept templates of one scope, sorted by key. */
function keepScope(
  scope: Scope,
  kept: ReadonlySet<string>,
): Map<string, TemplateCount> {
  const keys = [...scope.keys()].filter((key) => kept.has(key));
  keys.sort(compareKeys);
  const result = new Map<string, TemplateCount>();
  for (const key of keys) {
    const tally = scope.get(key);
    if (tally === undefined) continue;
    result.set(key, { text: tally.text, uses: tally.uses, docs: tally.docs });
  }
  return result;
}

/** The templates to keep in the repo scope: most docs first, then by hash. */
function rankKept(repo: Scope): string[] {
  const ranked: [string, Tally][] = [];
  for (const entry of repo) {
    if (entry[1].docs >= MIN_SAVED_TEMPLATE_DOCS) ranked.push(entry);
  }
  ranked.sort((a, b) => b[1].docs - a[1].docs || compareKeys(a[0], b[0]));
  return ranked.slice(0, MAX_SAVED_TEMPLATES).map(([hash]) => hash);
}

/**
 * Which templates each doc type keeps. Rows are added template by template in
 * rank order; when the next template's rows would pass the budget, no more
 * rows are added.
 */
function budgetTypeRows(
  rankedKeys: readonly string[],
  typesOf: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  const allowed = new Map<string, Set<string>>();
  let rows = 0;
  for (const hash of rankedKeys) {
    const names = typesOf.get(hash) ?? [];
    if (rows + names.length > MAX_SAVED_TEMPLATE_TYPE_ROWS) break;
    rows += names.length;
    for (const name of names) {
      let hashes = allowed.get(name);
      if (hashes === undefined) {
        hashes = new Set();
        allowed.set(name, hashes);
      }
      hashes.add(hash);
    }
  }
  return allowed;
}

/** Settles, hashes and adds up every doc's templates, per doc type and for the repo. */
export function countTemplates(
  docs: Iterable<TemplateDoc>,
  productNames: ProductNames,
): TemplateCounts {
  const hashes = new Map<string, string>();
  const repo: Scope = new Map();
  const types = new Map<string, Scope>();
  // The doc types that use each template, in the order they first did.
  const typesOf = new Map<string, string[]>();
  let docIndex = 0;
  for (const doc of docs) {
    docIndex += 1;
    let typeName: string | undefined;
    let typeScope: Scope | undefined;
    if (doc.docType.from !== "none" && doc.templates.length > 0) {
      typeName = doc.docType.type;
      typeScope = types.get(typeName);
      if (typeScope === undefined) {
        typeScope = new Map();
        types.set(typeName, typeScope);
      }
    }
    for (const template of doc.templates) {
      const text = settleTemplate(template, productNames);
      let hash = hashes.get(text);
      if (hash === undefined) {
        hash = templateHash(text);
        hashes.set(text, hash);
      }
      addUse(repo, hash, text, docIndex);
      if (typeScope !== undefined && typeName !== undefined) {
        if (!typeScope.has(hash)) {
          const names = typesOf.get(hash) ?? [];
          names.push(typeName);
          typesOf.set(hash, names);
        }
        addUse(typeScope, hash, text, docIndex);
      }
    }
  }

  const rankedKeys = rankKept(repo);
  const allowed = budgetTypeRows(rankedKeys, typesOf);
  const docTypes = new Map<string, ReadonlyMap<string, TemplateCount>>();
  for (const name of [...types.keys()].sort(compareKeys)) {
    const scope = types.get(name);
    const keep = allowed.get(name);
    if (scope === undefined || keep === undefined) continue;
    const counts = keepScope(scope, keep);
    if (counts.size > 0) docTypes.set(name, counts);
  }
  return { repo: keepScope(repo, new Set(rankedKeys)), docTypes };
}
