import { parentPort, workerData } from "node:worker_threads";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { createProductNameMatcher } from "../markdown/product-names.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { isPrepareRequest } from "../prepare/worker-messages.js";
import { analyseDoc, type AnalyseOptions } from "./analyse-doc.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isSource(value: unknown): value is VariantGroup["source"] {
  return value === "seed" || value === "team" || value === "discovered";
}

function readGroup(value: unknown): VariantGroup | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  if (!isSource(value.source)) return undefined;
  const { id, source } = value;
  if (value.kind === "synonym" && isStringList(value.variants)) {
    return { id, kind: "synonym", variants: value.variants, source };
  }
  if (
    value.kind === "verb-noun" &&
    typeof value.noun === "string" &&
    typeof value.verb === "string"
  ) {
    return {
      id,
      kind: "verb-noun",
      noun: value.noun,
      verb: value.verb,
      source,
    };
  }
  return undefined;
}

/** Throws (so the worker fails to start) on anything but a list of valid groups. */
function readGroups(data: unknown): VariantGroup[] {
  if (!isRecord(data) || !Array.isArray(data.groups)) {
    throw new Error("The analysis worker got no group list.");
  }
  const items: unknown[] = data.groups;
  const groups: VariantGroup[] = [];
  for (const item of items) {
    const group = readGroup(item);
    if (group === undefined) {
      throw new Error("The analysis worker got an invalid group.");
    }
    groups.push(group);
  }
  return groups;
}

/** undefined when there are no product names; throws on a bad list. */
function readProductNames(data: unknown): string[] | undefined {
  if (!isRecord(data) || data.productNames === undefined) return undefined;
  if (!isStringList(data.productNames)) {
    throw new Error("The analysis worker got invalid product names.");
  }
  return data.productNames;
}

const port = parentPort;
if (port !== null) {
  const names = readProductNames(workerData);
  const groups = readGroups(workerData);
  const registry = createExtractorRegistry(createBuiltInExtractors({ groups }));
  const templateTerms = createTemplateTerms(groups);
  const options: AnalyseOptions =
    names === undefined
      ? { registry, templateTerms }
      : {
          registry,
          templateTerms,
          productNames: createProductNameMatcher(names),
        };
  port.on("message", (message: unknown) => {
    if (!isPrepareRequest(message)) return;
    const result = analyseDoc(message.text, message.syntax, options);
    port.postMessage({ type: "result", id: message.id, result });
  });
  port.postMessage({ type: "ready" });
}
