import { describe, expect, it } from "vitest";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { headingCase } from "./heading-case.js";
import {
  countWordCase,
  countWordForms,
  learnProperNounForms,
  learnProperNouns,
  isMarkedForm,
  MAX_DOC_WORD_KEYS,
  MAX_PROPER_NOUNS,
  countWordCaseAndForms,
  PAGE_NAME_MIN_USES,
  pageNameKeys,
  properNounForm,
  properNounKey,
  sumWordCase,
  type WordCaseCount,
  type WordCaseTotal,
} from "./proper-nouns.js";

const RIGHT_QUOTE = String.fromCodePoint(0x2019);
const ACUTE = String.fromCodePoint(0x301);

describe("properNounKey", () => {
  it("lowercases and drops one trailing 's", () => {
    expect(properNounKey("Datadog")).toBe("datadog");
    expect(properNounKey("Datadog's")).toBe("datadog");
    expect(properNounKey("Datadog" + RIGHT_QUOTE + "s")).toBe("datadog");
    expect(properNounKey("Datadog's's")).toBe("datadog's");
    expect(properNounKey("ÉCOLE")).toBe("école");
  });

  it("gives a decomposed accent the same key as the precomposed one", () => {
    expect(properNounKey("e" + ACUTE)).toBe(properNounKey("é"));
  });
});

const DOC = [
  "Install Datadog on the host. Datadog sends metrics. The agent talks to Datadog: Agent settings live in a file.",
  "",
  "- Select **Settings** and open Datadog" +
    RIGHT_QUOTE +
    "s page in [the Datadog docs](https://x.y) (Datadog-specific).",
  "",
  "| Datadog | x |",
  "|---|---|",
  "| Use Datadog here | y |",
  "",
  "# Datadog heading",
  "",
].join("\n");

describe("countWordCase", () => {
  it("counts paragraph words that are not at a start position", () => {
    const counts = countWordCase(preparedDoc(DOC));
    const lowers = [
      "host",
      "sends",
      "metrics",
      "agent",
      "talks",
      "settings",
      "live",
      "file",
      "open",
      "page",
      "docs",
    ];
    const expected = new Map<string, WordCaseCount>([
      ["datadog", { upper: 4, lower: 0 }],
      ...lowers.map((w): [string, WordCaseCount] => [
        w,
        { upper: 0, lower: 1 },
      ]),
    ]);
    expect(counts).toEqual(expected);
  });

  it("returns plain data that survives structuredClone", () => {
    const counts = countWordCase(preparedDoc(DOC));
    expect(structuredClone(counts)).toEqual(counts);
  });
});

describe("sumWordCase", () => {
  const doc1 = new Map<string, WordCaseCount>([
    ["datadog", { upper: 3, lower: 0 }],
    ["agent", { upper: 1, lower: 2 }],
  ]);
  const doc2 = new Map<string, WordCaseCount>([
    ["datadog", { upper: 0, lower: 1 }],
    ["agent", { upper: 1, lower: 0 }],
  ]);
  const expected = new Map<string, WordCaseTotal>([
    ["datadog", { upper: 3, lower: 1, docs: 1 }],
    ["agent", { upper: 2, lower: 2, docs: 2 }],
  ]);

  it("adds counts and counts docs with a capital", () => {
    expect(sumWordCase([doc1, doc2])).toEqual(expected);
  });

  it("accepts a generator", () => {
    function* gen(): Generator<ReadonlyMap<string, WordCaseCount>> {
      yield doc1;
      yield doc2;
    }
    expect(sumWordCase(gen())).toEqual(expected);
  });
});

describe("learnProperNouns", () => {
  it("applies the cut-offs", () => {
    const totals = new Map<string, WordCaseTotal>([
      ["datadog", { upper: 9, lower: 1, docs: 3 }],
      ["edge", { upper: 5, lower: 0, docs: 2 }],
      ["agent", { upper: 8, lower: 2, docs: 4 }],
      ["rare", { upper: 4, lower: 0, docs: 4 }],
      ["solo", { upper: 20, lower: 0, docs: 1 }],
    ]);
    expect([...learnProperNouns(totals)].sort()).toEqual(["datadog", "edge"]);
  });
});

describe("end to end", () => {
  it("stops Datadog from making a heading title case", () => {
    const docs = [
      "We use Datadog here. Datadog sends metrics.\n",
      "Install the Datadog agent. Then open Datadog.\n",
      "Datadog is nice, and so is Datadog. Ask Datadog.\n",
    ].map((text) => preparedDoc(text));
    const names = learnProperNouns(sumWordCase(docs.map(countWordCase)));
    expect(names.has("datadog")).toBe(true);
    const heading = preparedDoc("## Disable Datadog\n").blocks[0]?.sentences[0];
    const tokens = heading?.tokens ?? [];
    expect(headingCase(tokens)).toBe("title");
    expect(headingCase(tokens, names)).toBeUndefined();
  });
});

function sentence(words: string[]): string {
  return `Then ${words.join(" ")} here.\n`;
}

/** Distinct letter strings, so a test can build thousands of different words. */
function letters(n: number): string {
  let out = "";
  let rest = n;
  do {
    out += String.fromCharCode(97 + (rest % 26));
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return out;
}

describe("countWordForms", () => {
  it("keeps the most used form, ignoring lower case", () => {
    const forms = countWordForms(
      preparedDoc(
        [
          "We use GitLab and GitLab and Gitlab, then gitlab.",
          "Then SSH and ssh and SSH keys.",
        ].join("\n\n"),
      ),
    );
    expect(forms.get("gitlab")).toEqual({
      form: "GitLab",
      count: 2,
      marked: 2,
      lower: 1,
    });
    expect(forms.get("ssh")).toEqual({
      form: "SSH",
      count: 2,
      marked: 2,
      lower: 1,
    });
  });

  it("counts a marked form at the start of a sentence, a capitalised one not", () => {
    const forms = countWordForms(
      preparedDoc("SSH is here. Kubernetes is here. We use Kubernetes.\n"),
    );
    expect(forms.get("ssh")).toEqual({
      form: "SSH",
      count: 1,
      marked: 1,
      lower: 0,
    });
    expect(forms.get("kubernetes")).toEqual({
      form: "Kubernetes",
      count: 1,
      marked: 0,
      lower: 0,
    });
  });

  it("treats a capitalised hyphenated word as capitalised, not marked", () => {
    const forms = countWordForms(
      preparedDoc(
        sentence(["Self-Managed", "Self-Managed", "Hyper-V", "GitLab-CI"]),
      ),
    );
    expect(forms.get("self-managed")).toEqual({
      form: "Self-Managed",
      count: 2,
      marked: 0,
      lower: 0,
    });
    expect(forms.get("hyper-v")).toEqual({
      form: "Hyper-V",
      count: 1,
      marked: 0,
      lower: 0,
    });
    expect(forms.get("gitlab-ci")).toEqual({
      form: "GitLab-CI",
      count: 1,
      marked: 1,
      lower: 0,
    });
  });

  it("breaks a tie by string order", () => {
    const forms = countWordForms(
      preparedDoc(sentence(["Gitlab", "GitLab", "Gitlab", "GitLab"])),
    );
    expect(forms.get("gitlab")).toEqual({
      form: "GitLab",
      count: 2,
      marked: 2,
      lower: 0,
    });
  });

  it("counts marked uses of the key apart from the form's own count", () => {
    const forms = countWordForms(
      preparedDoc(sentence(["Gitlab", "Gitlab", "Gitlab", "GitLab", "GITLAB"])),
    );
    expect(forms.get("gitlab")).toEqual({
      form: "Gitlab",
      count: 3,
      marked: 2,
      lower: 0,
    });
  });

  it("drops a possessive from the form", () => {
    const forms = countWordForms(
      preparedDoc(
        "We open GitLab's page and GitLab" + RIGHT_QUOTE + "s docs.\n",
      ),
    );
    expect(forms.get("gitlab")).toEqual({
      form: "GitLab",
      count: 2,
      marked: 2,
      lower: 0,
    });
  });

  it("has no form for a key that was only lower case", () => {
    const forms = countWordForms(
      preparedDoc("We use gitlab and gitlab here.\n"),
    );
    expect(forms.has("gitlab")).toBe(false);
  });

  it("leaves countWordCase as it was: a marked word is not counted there", () => {
    const counts = countWordCase(preparedDoc(sentence(["GitLab", "SSH"])));
    expect(counts.has("gitlab")).toBe(false);
    expect(counts.has("ssh")).toBe(false);
  });

  it("keeps at most one form per key, within the per-doc key cap", () => {
    const words = Array.from(
      { length: MAX_DOC_WORD_KEYS + 50 },
      (_, i) => "Zz" + letters(i),
    );
    const forms = countWordForms(
      preparedDoc("Start " + words.join(" ") + ".\n"),
    );
    expect(forms.size).toBeLessThanOrEqual(MAX_DOC_WORD_KEYS);
    expect(forms.size).toBeGreaterThan(MAX_DOC_WORD_KEYS - 1);
  });

  it("caps marked forms too, which the word case counts do not cover", () => {
    // Marked words are not countable, so only the form cap limits them.
    const words = Array.from(
      { length: MAX_DOC_WORD_KEYS + 50 },
      (_, i) => "qQ" + letters(i),
    );
    const forms = countWordForms(
      preparedDoc("Start " + words.join(" ") + ".\n"),
    );
    expect(forms.size).toBe(MAX_DOC_WORD_KEYS);
  });
});

describe("properNounForm and isMarkedForm", () => {
  it("keeps the case and drops one trailing 's", () => {
    expect(properNounForm("GitLab")).toBe("GitLab");
    expect(properNounForm("GitLab's")).toBe("GitLab");
    expect(properNounForm("GitLab" + RIGHT_QUOTE + "S")).toBe("GitLab");
    expect(properNounForm("GitLab's's")).toBe("GitLab's");
  });

  it("marks a form with an upper-case letter after the first", () => {
    for (const form of ["GitLab", "SSH", "iOS", "OAuth", "eBPF"]) {
      expect(isMarkedForm(form)).toBe(true);
    }
    for (const form of ["GitLab-CI", "self-hosted-GitLab"]) {
      expect(isMarkedForm(form)).toBe(true);
    }
    // Capitalised hyphenated words are not marked.
    for (const form of ["Self-Managed", "Hyper-V", "Just-In-Time", "X-Ray"]) {
      expect(isMarkedForm(form)).toBe(false);
    }
    for (const form of ["Kubernetes", "gitlab", "A", "I", ""]) {
      expect(isMarkedForm(form)).toBe(false);
    }
  });
});

describe("learnProperNounForms", () => {
  const form = (value: string, count: number, marked = 0, lower = 0) => ({
    form: value,
    count,
    marked,
    lower,
  });
  const total = (upper: number, lower: number, docs = 2): WordCaseTotal => ({
    upper,
    lower,
    docs,
  });
  const none = new Set<string>();
  const noTotals = new Map<string, WordCaseTotal>();

  it("picks the form with the highest summed count for a learned key", () => {
    const result = learnProperNounForms(
      [
        new Map([["gitlab", form("Gitlab", 3)]]),
        new Map([["gitlab", form("GitLab", 2, 2)]]),
        new Map([["gitlab", form("GitLab", 2, 2)]]),
      ],
      new Set(["gitlab"]),
      new Map([["gitlab", total(10, 0)]]),
    );
    expect(result.get("gitlab")).toBe("GitLab");
  });

  it("breaks a tie by string order", () => {
    const result = learnProperNounForms(
      [
        new Map([["ssh", form("Ssh", 2)]]),
        new Map([["ssh", form("SSH", 2, 2)]]),
      ],
      new Set(["ssh"]),
      new Map([["ssh", total(4, 0)]]),
    );
    expect(result.get("ssh")).toBe("SSH");
  });

  it("gives a form to a marked key that meets the proper noun bars", () => {
    const docs = [
      new Map([["ssh", form("SSH", 3, 3)]]),
      new Map([["ssh", form("SSH", 2, 2)]]),
    ];
    const result = learnProperNounForms(
      docs,
      none,
      new Map([["ssh", total(0, 0)]]),
    );
    expect([...result]).toEqual([["ssh", "SSH"]]);
  });

  it("uses the most used marked form, not a capitalised one", () => {
    const docs = [
      new Map([["gitlab", form("Gitlab", 9, 1)]]),
      new Map([["gitlab", form("GitLab", 2, 2)]]),
      new Map([["gitlab", form("GitLab", 2, 2)]]),
    ];
    const result = learnProperNounForms(docs, none, noTotals);
    expect(result.get("gitlab")).toBe("GitLab");
  });

  it("gives no form to a marked word mostly written in lower case", () => {
    const docs = [
      new Map([["ssh", form("SSH", 3, 3, 30)]]),
      new Map([["ssh", form("SSH", 2, 2, 20)]]),
    ];
    // The word-case totals are not consulted for the lower-case uses.
    const result = learnProperNounForms(docs, none, noTotals);
    expect(result.size).toBe(0);
  });

  it("gives no form to a common word in capitals, though the word-case counter never sees it", () => {
    const caps = "We need this AND that, OR this, NOT that, TO the end.\n\n";
    const lowerText =
      "We read this and that, or this, not that, to the end and so on. ".repeat(
        6,
      );
    const docs = [1, 2, 3].map((n) =>
      countWordForms(preparedDoc(caps + lowerText + `Doc ${String(n)}.\n`)),
    );
    for (const key of ["and", "or", "not", "to"]) {
      expect(docs[0]?.get(key)?.marked).toBe(1);
      expect(docs[0]?.get(key)?.lower).toBeGreaterThan(5);
    }
    const totals = sumWordCase(docs.map(() => new Map()));
    expect(learnProperNounForms(docs, none, totals).size).toBe(0);
  });

  describe("common words that look like acronyms", () => {
    // Real docs: "a" and "us" and "get" are common in lower case everywhere,
    // and the capitalised or all-caps form turns up in a few docs.
    const plain =
      "You can get a copy and contact us to get a quote, so get started with us. ".repeat(
        4,
      );
    const docWith = (extra: string) =>
      countWordForms(preparedDoc(plain + extra + "\n"));

    it("gives no form to US, GET or A when the lower-case word is common", () => {
      const docs = [
        docWith("We ship to the US and GET and PUT it. Plan A is a plan."),
        docWith("Offices in the US use GET and A for tests, US teams. GET it."),
        docWith("The US and GET once more, and the US again. Plan A."),
      ];
      // The word-case totals count lower-case "us" and "get" in every doc.
      const totals = new Map<string, WordCaseTotal>([
        ["us", total(0, 40)],
        ["get", total(0, 80)],
      ]);
      const result = learnProperNounForms(docs, none, totals);
      expect(result.has("us")).toBe(false);
      expect(result.has("get")).toBe(false);
      expect(result.has("a")).toBe(false);
    });

    it("gives no form to a learned key that is a one-letter word", () => {
      const docs = [1, 2].map(() => new Map([["a", form("A", 6)]]));
      const result = learnProperNounForms(
        docs,
        new Set(["a"]),
        new Map([["a", total(12, 0)]]),
      );
      expect(result.has("a")).toBe(false);
    });

    it("counts lower-case uses in docs that only have a capitalised form", () => {
      const doc = countWordForms(
        preparedDoc(
          "We know Kubernetes well and we say kubernetes too. Use Kubernetes.\n",
        ),
      );
      expect(doc.get("kubernetes")).toMatchObject({ count: 2, lower: 1 });
    });

    it("gives no form to a learned word that is mostly lower case", () => {
      const docs = [1, 2, 3].map(
        () => new Map([["get", form("Get", 2, 0, 20)]]),
      );
      const result = learnProperNounForms(
        docs,
        new Set(["get"]),
        new Map([["get", total(6, 0)]]),
      );
      expect(result.has("get")).toBe(false);
    });
  });

  it("keeps real acronyms and names", () => {
    const text =
      "We use GitLab and SSH and REST and Kubernetes here. ".repeat(10) +
      "One rest stop.\n";
    const docs = [1, 2].map(() => countWordForms(preparedDoc(text)));
    const totals = new Map<string, WordCaseTotal>([
      ["kubernetes", total(10, 0)],
    ]);
    const result = learnProperNounForms(docs, new Set(["kubernetes"]), totals);
    expect([...result]).toEqual([
      ["gitlab", "GitLab"],
      ["kubernetes", "Kubernetes"],
      ["rest", "REST"],
      ["ssh", "SSH"],
    ]);
  });

  it("keeps GitLab and SSH when their lower-case uses are rare", () => {
    const text = "We use GitLab and SSH here. ".repeat(10) + "One ssh case.\n";
    const docs = [1, 2].map(() => countWordForms(preparedDoc(text)));
    const result = learnProperNounForms(docs, none, noTotals);
    expect([...result]).toEqual([
      ["gitlab", "GitLab"],
      ["ssh", "SSH"],
    ]);
  });

  it("needs enough uses and docs", () => {
    const few = [
      new Map([["ssh", form("SSH", 2, 2)]]),
      new Map([["ssh", form("SSH", 2, 2)]]),
    ];
    expect(learnProperNounForms(few, none, noTotals).size).toBe(0);
    const oneDoc = [new Map([["ssh", form("SSH", 9, 9)]])];
    expect(learnProperNounForms(oneDoc, none, noTotals).size).toBe(0);
  });

  it("ignores a key that is neither learned nor marked", () => {
    const docs = [
      new Map([["other", form("Other", 9)]]),
      new Map([["other", form("Other", 9)]]),
    ];
    expect(learnProperNounForms(docs, none, noTotals).size).toBe(0);
  });

  it("returns entries sorted by key", () => {
    const result = learnProperNounForms(
      [
        new Map([
          ["ssh", form("SSH", 1)],
          ["gitlab", form("GitLab", 1)],
        ]),
      ],
      new Set(["ssh", "gitlab"]),
      new Map([
        ["ssh", total(6, 0)],
        ["gitlab", total(6, 0)],
      ]),
    );
    expect([...result.keys()]).toEqual(["gitlab", "ssh"]);
  });

  it("keeps at most MAX_PROPER_NOUNS keys, the most used first", () => {
    const keys = Array.from(
      { length: MAX_PROPER_NOUNS + 3 },
      (_, i) => `k${String(i).padStart(6, "0")}`,
    );
    const doc = new Map(keys.map((key) => [key, form("Kk", 1)] as const));
    const totals = new Map(
      keys.map((key, i) => [key, total(i < 3 ? 100 : 5, 0)] as const),
    );
    const result = learnProperNounForms([doc], new Set(keys), totals);
    expect(result.size).toBe(MAX_PROPER_NOUNS);
    for (const key of keys.slice(0, 3)) expect(result.has(key)).toBe(true);
    const lastKey = keys.at(-1) ?? "";
    expect(result.has(lastKey)).toBe(false);
  });
});

describe("pageNameKeys", () => {
  const names = (text: string): string[] =>
    [...pageNameKeys(preparedDoc(text))].sort();

  it("uses a minimum of 2", () => {
    expect(PAGE_NAME_MIN_USES).toBe(2);
  });

  it("takes words the page capitalises twice mid-sentence", () => {
    expect(
      names("Install Docker Engine now. Then start Docker Engine.\n"),
    ).toEqual(["docker", "engine"]);
  });

  it("gives nothing for one use", () => {
    expect(names("Install Docker Engine now.\n")).toEqual([]);
  });

  it("gives nothing when the page also writes the word in lower case", () => {
    expect(
      names("Install Docker Engine now. Start Docker Engine. Fix docker.\n"),
    ).toEqual(["engine"]);
    expect(names("Use Server twice: Use Server. Then a server.\n")).toEqual([]);
  });

  it("gives nothing for sentence starts", () => {
    expect(names("Docker runs. Docker stops.\n")).toEqual([]);
  });

  it("gives nothing for words capitalised only in headings", () => {
    expect(names("## Docker Engine\n\n## Docker Engine\n\nText.\n")).toEqual(
      [],
    );
  });

  it("is worked out once per doc object, and not shared between docs", () => {
    const doc = preparedDoc("Use Docker Engine. Start Docker Engine.\n");
    expect(pageNameKeys(doc)).toBe(pageNameKeys(doc));
    const other = preparedDoc("Nothing here.\n");
    expect([...pageNameKeys(other)]).toEqual([]);
    expect([...pageNameKeys(doc)].sort()).toEqual(["docker", "engine"]);
  });
});

describe("countWordCaseAndForms memo", () => {
  it("counts twice on the same doc object with the same maps", () => {
    const doc = preparedDoc("Use Docker Engine. Start Docker Engine.\n");
    const first = countWordCaseAndForms(doc);
    const second = countWordCaseAndForms(doc);
    expect(second).toBe(first);
    expect(countWordCase(doc)).toBe(first.counts);
    expect(countWordForms(doc)).toBe(first.forms);
  });

  it("does not leak counts from one doc into another", () => {
    const a = preparedDoc("Use Docker Engine.\n");
    const b = preparedDoc("Use Kubernetes Engine.\n");
    expect(countWordCase(a).has("kubernetes")).toBe(false);
    expect(countWordCase(b).has("docker")).toBe(false);
  });
});
