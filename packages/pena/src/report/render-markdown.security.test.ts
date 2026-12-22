import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { renderReportMarkdown } from "./render-markdown.js";
import type {
  HouseStyleReport,
  ReportDimension,
  ReportValue,
} from "./report-model.js";

const ELLIPSIS = String.fromCodePoint(0x2026);
const FFFD = String.fromCodePoint(0xfffd);

const HOSTILE: readonly string[] = [
  "[x](javascript:alert(1))",
  "![i](http://e.x/a.png)",
  "<script>alert(1)</script>",
  "<!-- x",
  "<http://e.x>",
  "www.e.x",
  "https://e.x",
  "HTTP://E.X/a",
  "WWW.e.x/path?q=1",
  "see (www.e.x).",
  "mailto:a@b.c",
  "xmpp:a@b.c/r",
  "(a@b.c).",
  "a@b.c.",
  "<a@b.c>",
  "x-https://e.x",
  "1. x",
  "1) x",
  "- x",
  "+ x",
  "= x",
  "snake_case*word*x_y",
  "__a__ **b** ~~c~~",
  "a_b_c",
  "_a_b",
  "a_b_",
  "_a_",
  "a__b__c",
  "a___b___c",
  "__a_b__",
  "a_*b*_c",
  "*a_b*_c_",
  "a_**b**_c",
  "1_2_3",
  "a_ b _c",
  "a_(b)_c",
  "a_" + String.fromCodePoint(0x4e2d) + "_" + String.fromCodePoint(0x6587),
  String.fromCodePoint(0x4e2d) + "_" + String.fromCodePoint(0x6587) + "_",
  "_" + String.fromCodePoint(0x4e2d) + "_" + String.fromCodePoint(0x6587),
  "\u00e9_\u00e0_\u00fc",
  "_\u00e9_\u00e0",
  "a_\u00e9__b",
  "x_" + String.fromCodePoint(0x1d400) + "_y",
  "a_b.c_d",
  "a_-b_",
  "a | b",
  "`",
  "*b*",
  "&lt;",
  "\\",
  "x\n# H",
  "__proto__",
  "a".repeat(10_000),
  `a${String.fromCodePoint(0x202e)}b${String.fromCodePoint(0x200f)}c${String.fromCodePoint(0xfeff)}d`,
  `a${String.fromCodePoint(0x1f600)}${"b".repeat(250)}`,
];

/** What a reader should see of a hostile string after the documented changes. */
function expectedVisible(text: string): string {
  const bidi = new Set([0x200e, 0x200f, 0xfeff]);
  let out = "";
  let count = 0;
  for (const char of text) {
    if (count === 200) return out + ELLIPSIS;
    count += 1;
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x0d) out += " ";
    else if (
      bidi.has(code) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      out += FFFD;
    else out += char;
  }
  return out;
}

function encodedPath(path: string): string {
  return path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[()'*!~]/g,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

function value(name: string, file: string): ReportValue {
  return {
    value: name,
    observations: 3,
    docs: 2,
    share: 0.6,
    evidence: [{ file, line: 4 }],
    spelling: undefined,
  };
}

function dimension(
  name: string,
  winner: string,
  file: string,
): ReportDimension {
  return {
    dimension: name,
    status: "convention",
    winner,
    totalObservations: 5,
    docs: 5,
    values: [value(winner, file), value(`${winner}2`, file)],
    otherValues: 0,
    otherObservations: 0,
  };
}

function hostileReport(h: string): HouseStyleReport {
  const file = `docs/${h}/a b.md`;
  const noClear: ReportDimension = {
    ...dimension("term.sample", h, file),
    status: "no-clear-convention",
    winner: undefined,
  };
  return {
    prod: {
      branch: h,
      ref: `refs/remotes/${h}`,
      commit: "<b>`|x[y](z)",
      committedAt: "2026-11-26T14:03:11+01:00",
    },
    settings: {
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: h,
    },
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    totals: {
      listedDocs: 9,
      analysedDocs: 9,
      skipped: 0,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      untypedDocs: 0,
    },
    tooFewDocs: undefined,
    conventionCount: 4,
    teamTerms: [],
    evidenceUnavailableDocs: 0,
    repo: {
      docs: 9,
      dimensions: [
        dimension(h, "plain", file),
        dimension("heading.case.h1", h, file),
        dimension("code.lang-name.shell", h, file),
        noClear,
      ],
      commonSections: [{ name: h, displayName: h, docs: 4, share: 0.4 }],
    },
    docTypes: [
      {
        type: h,
        docs: 9,
        assignedBy: {
          frontmatter: 2,
          folder: 1,
          rules: [{ rule: 1, include: [h, "docs/**"], docs: 3 }],
        },
        ownCounts: true,
        differences: [dimension("heading.case.h2plus", h, file)],
        commonSections: [{ name: h, displayName: h, docs: 3, share: 0.3 }],
      },
    ],
  };
}

function parse(markdown: string): ReturnType<typeof tree> {
  return tree(markdown);
}

function tree(markdown: string) {
  return unified().use(remarkParse).use(remarkGfm).parse(markdown);
}

describe.each(HOSTILE.map((h) => [h.slice(0, 30), h] as const))(
  "hostile text %j",
  (_label, h) => {
    const markdown = renderReportMarkdown(hostileReport(h));
    const root = parse(markdown);

    it("has no html or image nodes", () => {
      const bad: string[] = [];
      visit(root, (node) => {
        if (
          node.type === "html" ||
          node.type === "image" ||
          node.type === "imageReference" ||
          node.type === "linkReference" ||
          node.type === "definition"
        )
          bad.push(node.type);
      });
      expect(bad).toEqual([]);
    });

    it("only has evidence links to the encoded path", () => {
      const expected = `${encodedPath(`docs/${h}/a b.md`)}#L4`;
      const urls: string[] = [];
      visit(root, (node) => {
        if (node.type === "link") urls.push(node.url);
      });
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toBe(expected);
    });

    it("keeps every table row as wide as its header", () => {
      let tables = 0;
      visit(root, (node) => {
        if (node.type !== "table") return;
        tables += 1;
        const width = node.children[0]?.children.length ?? 0;
        expect(width).toBeGreaterThan(0);
        for (const row of node.children) {
          expect(row.children).toHaveLength(width);
        }
      });
      expect(tables).toBeGreaterThan(3);
    });

    it("keeps the visible text", () => {
      let text = "";
      visit(root, (node) => {
        if (node.type === "text" || node.type === "inlineCode") {
          text += node.value.replaceAll(String.fromCodePoint(0x200b), "");
        }
      });
      const visible = expectedVisible(h);
      expect(text).toContain(visible);
      // Section names start with an upper-cased first letter.
      expect(text).toContain(Array.from(visible).slice(1).join(""));
      expect(text).toContain(expectedVisible(`docs/${h}/a b.md line 4`));
      // Branch, doc type heading and frontmatter key each show it too.
      expect(text.split(visible).length).toBeGreaterThan(5);
    });

    it("has no emphasis, strikethrough or nested lists", () => {
      const bad: string[] = [];
      visit(root, (node, _index, parent) => {
        if (
          node.type === "emphasis" ||
          node.type === "strong" ||
          node.type === "delete"
        )
          bad.push(node.type);
        if (node.type === "list" && parent?.type === "listItem")
          bad.push("nested list");
      });
      expect(bad).toEqual([]);
    });

    it("keeps one heading per section and no extra headings", () => {
      const headings: string[] = [];
      visit(root, (node) => {
        if (node.type === "heading") headings.push(String(node.depth));
      });
      expect(headings.filter((d) => d === "1")).toHaveLength(1);
      expect(headings.filter((d) => d === "3")).toHaveLength(1);
    });
  },
);

describe("prototype names", () => {
  it("shows __proto__ and constructor as plain text", () => {
    const report = hostileReport("constructor");
    expect(renderReportMarkdown(report)).toContain("constructor");
    expect(renderReportMarkdown(hostileReport("__proto__"))).toContain(
      "\\_\\_proto\\_\\_",
    );
  });
});

describe("code spans from repo text", () => {
  function inlineCodes(report: HouseStyleReport): string[] {
    const root = tree(renderReportMarkdown(report));
    const found: string[] = [];
    const bad: string[] = [];
    visit(root, (node) => {
      if (node.type === "inlineCode") found.push(node.value);
      if (
        node.type === "html" ||
        node.type === "emphasis" ||
        node.type === "strong"
      )
        bad.push(node.type);
    });
    expect(bad).toEqual([]);
    return found;
  }

  it("keeps a marker with backticks, pipes and tags inside its code span", () => {
    const spelling = "`x` | <b>*y*</b>\n# H";
    const base = hostileReport("plain");
    const report: HouseStyleReport = {
      ...base,
      repo: {
        ...base.repo,
        commonSections: [],
        dimensions: [
          {
            ...dimension("admonition.syntax", "github-alert", "a.md"),
            values: [{ ...value("github-alert", "a.md"), spelling }],
            winner: "github-alert",
          },
        ],
      },
      docTypes: [],
    };
    expect(inlineCodes(report)).toContain("`x` | <b>*y*</b> # H");
  });

  it("keeps an unknown heading key and a language name in code spans", () => {
    const key = '{{% heading "a`b|c" %}}';
    const base = hostileReport("plain");
    const report: HouseStyleReport = {
      ...base,
      repo: {
        ...base.repo,
        dimensions: [dimension("code.lang-name.x`y", "a`|b", "a.md")],
        commonSections: [{ name: key, displayName: key, docs: 5, share: 0.5 }],
      },
      docTypes: [],
    };
    const codes = inlineCodes(report);
    expect(codes).toContain("a`|b");
    expect(codes).toContain("x`y");
    expect(codes).toContain(key);
  });
});

describe("renderReportMarkdown example link text", () => {
  it("keeps a crafted path inside one link, with no code, image or HTML", () => {
    const file = "docs/a](http://e.x) `b` \u001b[31mc.md";
    const base = hostileReport("plain");
    const report: HouseStyleReport = {
      ...base,
      repo: {
        ...base.repo,
        commonSections: [],
        dimensions: [
          {
            ...dimension("heading.case.h1", "title", file),
            values: [
              { ...value("title", file), evidence: [{ file, line: 4 }] },
            ],
          },
        ],
      },
      docTypes: [],
    };
    const markdown = renderReportMarkdown(report);
    expect(markdown).not.toContain("\u001b");
    const root = tree(markdown);
    const urls: string[] = [];
    const linkTexts: string[] = [];
    const bad: string[] = [];
    visit(root, (node) => {
      if (node.type === "link") {
        urls.push(node.url);
        for (const child of node.children) {
          if (child.type === "text")
            linkTexts.push(
              child.value.replaceAll(String.fromCodePoint(0x200b), ""),
            );
          else bad.push(`${child.type} inside link`);
        }
      }
      if (
        node.type === "html" ||
        node.type === "image" ||
        node.type === "inlineCode" ||
        node.type === "emphasis" ||
        node.type === "strong"
      )
        bad.push(node.type);
    });
    expect(bad).toEqual([]);
    expect(urls).toEqual([`${encodedPath(file)}#L4`]);
    expect(linkTexts).toHaveLength(1);
    expect(linkTexts[0]).toContain("a](http://e.x) `b` ");
    expect(linkTexts[0]).toMatch(/c\.md line 4$/);
  });
});

describe("a hostile chosen term", () => {
  it.each([
    "](x) | <b>",
    "- x",
    "1. x",
    "![i](http://e.x/a.png) **b**",
    "www.e.x http://e.x a@e.x",
  ])("keeps %j as plain text in one list item", (term) => {
    const report: HouseStyleReport = {
      ...hostileReport("plain"),
      teamTerms: [
        {
          groupId: "x",
          term,
          places: [{ dimension: "term.x", termDocs: 1, docs: 2 }],
          settled: false,
        },
      ],
    };
    const root = tree(renderReportMarkdown(report));
    const bad: string[] = [];
    const items: string[] = [];
    visit(root, (node, _index, parent) => {
      if (
        node.type === "html" ||
        node.type === "image" ||
        node.type === "emphasis" ||
        node.type === "strong" ||
        (node.type === "list" && parent?.type === "listItem")
      )
        bad.push(node.type);
      if (node.type === "listItem") {
        visit(node, "link", (child) => {
          bad.push(child.type);
        });
        let text = "";
        visit(node, "text", (child) => {
          text += child.value.replaceAll(String.fromCodePoint(0x200b), "");
        });
        items.push(text);
      }
    });
    expect(bad).toEqual([]);
    expect(items).toContain(
      `${term}: used in 1 of the 2 docs where this comes up.`,
    );
  });
});
