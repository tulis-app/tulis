import type { DocumentExtractor } from "../extract/extractor.js";
import type { Finding } from "../extract/observation.js";
import { isOutputBlock } from "./command-output.js";
import { findCodeBlocks } from "./find-code-blocks.js";

/** `code.lang-tag`: `present` or `missing`, one per fenced code block that is not command output. */
export function createCodeLangTagExtractor(): DocumentExtractor {
  return {
    id: "code.lang-tag",
    scope: "document",
    extract(doc): readonly Finding[] {
      const findings: Finding[] = [];
      for (const block of findCodeBlocks(doc)) {
        if (block.fence === "indented") continue;
        if (isOutputBlock(block)) continue;
        findings.push({
          dimension: "code.lang-tag",
          value: block.lang === undefined ? "missing" : "present",
          range: block.range,
        });
      }
      return findings;
    },
  };
}
