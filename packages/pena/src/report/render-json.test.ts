import { describe, expect, it } from "vitest";
import { renderReportJson } from "./render-json.js";
import type { HouseStyleReport, ReportDimension } from "./report-model.js";

function report(): HouseStyleReport {
  return {
    prod: {
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: "0123456789abcdef0123456789abcdef01234567",
      committedAt: "2026-11-26T14:03:11+01:00",
    },
    settings: {
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: undefined,
    },
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    totals: {
      listedDocs: 1500,
      analysedDocs: 1200,
      skipped: 3,
      nonEnglish: 200,
      tooLarge: 1,
      missing: 2,
      untypedDocs: 40,
    },
    tooFewDocs: undefined,
    conventionCount: 2,
    teamTerms: [],
    evidenceUnavailableDocs: 4,
    repo: {
      docs: 948,
      dimensions: [
        {
          dimension: "heading.case.h1",
          status: "convention",
          winner: "sentence",
          totalObservations: 3,
          docs: 7,
          values: [
            {
              value: "sentence",
              observations: 2,
              docs: 2,
              share: 0.666666666,
              evidence: [{ file: "docs/a.md", line: 3 }],
              spelling: "> [!note]",
            },
            {
              value: "title",
              observations: 1,
              docs: 1,
              share: 0.1,
              evidence: [],
              spelling: undefined,
            },
          ],
          otherValues: 1,
          otherObservations: 5,
        },
        {
          dimension: "shape.intro",
          status: "too-few-docs",
          winner: undefined,
          totalObservations: 0,
          docs: 0,
          values: [],
          otherValues: 0,
          otherObservations: 0,
        },
      ],
      commonSections: [
        {
          name: "prerequisites",
          displayName: "Prerequisites",
          docs: 61,
          share: 0.064345,
        },
      ],
    },
    docTypes: [
      {
        type: "tutorial",
        docs: 19,
        assignedBy: {
          frontmatter: 12,
          folder: 3,
          rules: [{ rule: 1, include: ["docs/api/**"], docs: 4 }],
        },
        ownCounts: true,
        differences: [],
        commonSections: [
          {
            name: "objectives",
            displayName: "Objectives",
            docs: 12,
            share: 0.5,
          },
        ],
      },
    ],
  };
}

const META = { tulisVersion: "1", elapsedMs: 0, warnings: [] };

describe("renderReportJson", () => {
  it("writes the recency right after the settings, field by field", () => {
    const recencyOf = (recency: HouseStyleReport["recency"]) => {
      const text = renderReportJson({ ...report(), recency }, META);
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const keys = Object.keys(parsed);
      expect(keys[keys.indexOf("settings") + 1]).toBe("recency");
      const value = parsed["recency"] as object;
      return { keys: Object.keys(value), value };
    };
    expect(
      recencyOf({ kind: "weighted", halfLifeDays: 730, complete: false }),
    ).toEqual({
      keys: ["kind", "halfLifeDays", "complete"],
      value: { kind: "weighted", halfLifeDays: 730, complete: false },
    });
    for (const reason of [
      "shallow-clone",
      "no-history",
      "unavailable",
    ] as const) {
      expect(recencyOf({ kind: "equal", reason })).toEqual({
        keys: ["kind", "reason"],
        value: { kind: "equal", reason },
      });
    }
  });

  it("writes a boolean reportOnly right after status on every dimension", () => {
    const base = report();
    const lang = {
      ...base.repo.dimensions[0],
      dimension: "code.lang-tag",
    } as ReportDimension;
    const withLang: HouseStyleReport = {
      ...base,
      repo: { ...base.repo, dimensions: [...base.repo.dimensions, lang] },
    };
    const parsed = JSON.parse(renderReportJson(withLang, META)) as {
      repo: { dimensions: Record<string, unknown>[] };
    };
    const dimensions = parsed.repo.dimensions;
    expect(dimensions.length).toBeGreaterThan(1);
    for (const dimension of dimensions) {
      const keys = Object.keys(dimension);
      expect(keys[keys.indexOf("status") + 1]).toBe("reportOnly");
      expect(dimension["reportOnly"]).toBe(
        dimension["dimension"] === "code.lang-tag",
      );
    }
    expect(dimensions.some((d) => d["reportOnly"] === true)).toBe(true);
    expect(dimensions.some((d) => d["reportOnly"] === false)).toBe(true);
  });

  it("keeps schemaVersion 1", () => {
    const parsed = JSON.parse(renderReportJson(report(), META)) as {
      schemaVersion: number;
    };
    expect(parsed.schemaVersion).toBe(1);
  });

  it("writes the exact layout", () => {
    expect(
      renderReportJson(report(), {
        tulisVersion: "1.2.3",
        elapsedMs: 42,
        warnings: ["A note."],
      }),
    ).toMatchInlineSnapshot(`
        "{
          "schemaVersion": 1,
          "tulisVersion": "1.2.3",
          "kind": "house-style-report",
          "prodBranch": "main",
          "prodRef": "refs/remotes/origin/main",
          "prodCommit": "0123456789abcdef0123456789abcdef01234567",
          "prodCommitDate": "2026-11-26T14:03:11+01:00",
          "settings": {
            "threshold": 0.8,
            "minDocs": 5,
            "docTypeMinDocs": 5,
            "frontmatterKey": null
          },
          "recency": {
            "kind": "weighted",
            "halfLifeDays": 730,
            "complete": true
          },
          "totals": {
            "listedDocs": 1500,
            "analysedDocs": 1200,
            "skipped": 3,
            "nonEnglish": 200,
            "tooLarge": 1,
            "missing": 2,
            "untypedDocs": 40
          },
          "tooFewDocs": null,
          "conventionCount": 2,
          "evidenceUnavailableDocs": 4,
          "teamTerms": [],
          "repo": {
            "docs": 948,
            "dimensions": [
              {
                "dimension": "heading.case.h1",
                "status": "convention",
                "reportOnly": false,
                "winner": "sentence",
                "teamChoice": null,
                "totalObservations": 3,
                "docs": 7,
                "values": [
                  {
                    "value": "sentence",
                    "observations": 2,
                    "docs": 2,
                    "share": 0.6667,
                    "evidence": [
                      {
                        "file": "docs/a.md",
                        "line": 3
                      }
                    ],
                    "text": "Sentence case"
                  },
                  {
                    "value": "title",
                    "observations": 1,
                    "docs": 1,
                    "share": 0.1,
                    "evidence": [],
                    "text": "Title case"
                  }
                ],
                "otherValues": 1,
                "otherObservations": 5,
                "name": "Page title case"
              },
              {
                "dimension": "shape.intro",
                "status": "too-few-docs",
                "reportOnly": false,
                "winner": null,
                "teamChoice": null,
                "totalObservations": 0,
                "docs": 0,
                "values": [],
                "otherValues": 0,
                "otherObservations": 0,
                "name": "Intro paragraph after the title"
              }
            ],
            "commonSections": [
              {
                "name": "prerequisites",
                "displayName": "Prerequisites",
                "docs": 61,
                "share": 0.0643
              }
            ]
          },
          "docTypes": [
            {
              "type": "tutorial",
              "docs": 19,
              "assignedBy": {
                "frontmatter": 12,
                "folder": 3,
                "rules": [
                  {
                    "rule": 1,
                    "include": [
                      "docs/api/**"
                    ],
                    "docs": 4
                  }
                ]
              },
              "ownCounts": true,
              "differences": [],
              "commonSections": [
                {
                  "name": "objectives",
                  "displayName": "Objectives",
                  "docs": 12,
                  "share": 0.5
                }
              ]
            }
          ],
          "command": "report",
          "elapsedMs": 42,
          "warnings": [
            "A note."
          ]
        }
        "
      `);
  });

  it("writes undefined as null and keeps tooFewDocs details", () => {
    const text = renderReportJson(report(), META);
    expect(text).toContain('"frontmatterKey": null');
    expect(text).toContain('"tooFewDocs": null');
    expect(text).toContain('"winner": null');
    const few = renderReportJson(
      { ...report(), tooFewDocs: { found: 3, needed: 5 } },
      META,
    );
    expect(few).toContain('"found": 3');
    expect(few).toContain('"needed": 5');
  });

  it("does not copy fields the renderer does not know", () => {
    const extra = { ...report(), secret: "leak" } as HouseStyleReport;
    const text = renderReportJson(extra, META);
    expect(text).not.toContain("leak");
  });

  it("keeps raw values and hostile text as JSON strings", () => {
    const base = report();
    const hostile = {
      ...base,
      prod: { ...base.prod, branch: "<b>|x</b>\n# H" },
    };
    const parsed = JSON.parse(renderReportJson(hostile, META)) as {
      prodBranch: string;
    };
    expect(parsed.prodBranch).toBe("<b>|x</b>\n# H");
  });
});

describe("renderReportJson with chosen terms", () => {
  const render = (value: HouseStyleReport): unknown =>
    JSON.parse(renderReportJson(value, META));

  it("gives null and an empty list without a choice", () => {
    expect(render(report())).toMatchObject({
      teamTerms: [],
      repo: { dimensions: [{ teamChoice: null }, { teamChoice: null }] },
    });
  });

  it("gives the choice beside what the counts say, and the terms", () => {
    const base = report();
    const teamTerms = [
      {
        groupId: "x",
        term: "title",
        places: [{ dimension: "term.x", termDocs: 1, docs: 3 }],
        settled: true,
      },
    ];
    const json = renderReportJson(
      {
        ...base,
        teamTerms,
        repo: {
          ...base.repo,
          dimensions: base.repo.dimensions.map((d) => ({
            ...d,
            teamChoice: "title",
          })),
        },
      },
      META,
    );
    expect(JSON.parse(json)).toMatchObject({
      teamTerms,
      repo: {
        dimensions: [
          { winner: "sentence", status: "convention", teamChoice: "title" },
          { winner: null, teamChoice: "title" },
        ],
      },
      schemaVersion: 1,
    });
    expect(json.indexOf('"teamTerms"')).toBeLessThan(json.indexOf('"repo"'));
    expect(json).toMatch(/"winner": "sentence",\s+"teamChoice": "title",/);
  });
});
