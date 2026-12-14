import { describe, expect, it } from "vitest";
import {
  applyWordForm,
  applyWrittenForm,
  inflectedForms,
  wordFormOf,
} from "./word-forms.js";

function expectForms(variant: string, expected: readonly string[]): void {
  expect(inflectedForms(variant)).toEqual(
    expect.arrayContaining([...expected]),
  );
}

describe("inflectedForms", () => {
  it("inflects the first word of a phrase", () => {
    expectForms("log in", ["logs in", "logged in", "logging in"]);
    expectForms("sign in", ["signs in", "signed in", "signing in"]);
    expectForms("click", ["clicks", "clicked", "clicking"]);
  });

  it("knows irregular verbs", () => {
    expectForms("choose", ["chooses", "chose", "chosen", "choosing"]);
    expectForms("go", ["goes", "went", "gone", "going"]);
  });

  it("doubles the last letter and keeps the plain forms", () => {
    expectForms("log", ["logged", "logging", "loged", "loging"]);
  });

  it("handles final e, y and ie", () => {
    expectForms("close", ["closes", "closed", "closing"]);
    expectForms("apply", ["applies", "applied", "applying"]);
    expectForms("tie", ["tying"]);
    expectForms("free", ["freed", "freeing"]);
  });

  it("handles endings in ch, oe and w", () => {
    expectForms("match", ["matches", "matched", "matching"]);
    expectForms("shoe", ["shoes", "shoed", "shoeing"]);
    const flow = inflectedForms("flow");
    expect(flow).toContain("flowed");
    expect(flow).not.toContain("flowwed");
    expect(flow).not.toContain("flowwing");
  });

  it("pluralises the last word of a phrase", () => {
    expectForms("access token", ["access tokens"]);
    expectForms("API token", ["api tokens"]);
    expectForms("for example", ["for examples"]);
  });

  it("gives nothing for words with digits or dots", () => {
    expect(inflectedForms("e.g.")).toEqual([]);
    expect(inflectedForms("2fa")).toEqual([]);
  });

  it("has no repeats and never the base", () => {
    for (const variant of ["cut", "set up", "log in", "API token", "go"]) {
      const forms = inflectedForms(variant);
      expect(new Set(forms).size).toBe(forms.length);
      expect(forms).not.toContain(variant.toLowerCase());
    }
  });

  it("treats a hyphenated word as one word", () => {
    expectForms("log-in", ["log-ins"]);
  });
});

describe("inflectedForms output", () => {
  it("keeps the exact list and order for sample variants", () => {
    expect(inflectedForms("log in")).toEqual([
      "logs in",
      "loged in",
      "loging in",
      "logged in",
      "logging in",
      "log ins",
    ]);
    expect(inflectedForms("set up")).toEqual([
      "sets up",
      "seting up",
      "setting up",
      "set ups",
    ]);
    expect(inflectedForms("access token")).toEqual([
      "accesses token",
      "accessed token",
      "accessing token",
      "access tokens",
    ]);
    expect(inflectedForms("open")).toEqual([
      "opens",
      "opened",
      "opening",
      "openned",
      "openning",
    ]);
    expect(inflectedForms("Set  Up")).toEqual(inflectedForms("set up"));
  });
});

describe("wordFormOf", () => {
  it("names the form the writer typed", () => {
    expect(wordFormOf("log in", "log in")).toBe("base");
    expect(wordFormOf("log in", "logs in")).toBe("third");
    expect(wordFormOf("log in", "logged in")).toBe("past");
    expect(wordFormOf("log in", "logging in")).toBe("ing");
    expect(wordFormOf("access token", "access tokens")).toBe("plural");
  });

  it("ignores hyphens, spaces and case", () => {
    expect(wordFormOf("log in", "Logged-In")).toBe("past");
    expect(wordFormOf("log in", "LOGIN")).toBe("base");
    expect(wordFormOf("log in", "loggedin")).toBe("past");
  });

  it("knows the misspelt doubled-letter forms and irregular pasts", () => {
    expect(wordFormOf("log in", "loging in")).toBe("ing");
    expect(wordFormOf("write", "wrote")).toBe("past");
    expect(wordFormOf("write", "written")).toBe("past");
  });

  it("prefers the base when a form looks the same", () => {
    expect(wordFormOf("set up", "set up")).toBe("base");
  });

  it("gives undefined for an unrelated word", () => {
    expect(wordFormOf("log in", "sign in")).toBeUndefined();
    expect(wordFormOf("log in", "")).toBeUndefined();
  });
});

describe("applyWordForm", () => {
  it("applies each verb ending to the first word", () => {
    expect(applyWordForm("sign in", "third")).toBe("signs in");
    expect(applyWordForm("sign in", "past")).toBe("signed in");
    expect(applyWordForm("sign in", "ing")).toBe("signing in");
  });

  it("doubles the last letter of a one-syllable verb only", () => {
    expect(applyWordForm("log in", "past")).toBe("logged in");
    expect(applyWordForm("log in", "ing")).toBe("logging in");
    expect(applyWordForm("open", "past")).toBe("opened");
    expect(applyWordForm("open", "ing")).toBe("opening");
  });

  it("uses the first irregular past", () => {
    expect(applyWordForm("set up", "past")).toBe("set up");
    expect(applyWordForm("choose", "past")).toBe("chose");
    expect(applyWordForm("go", "third")).toBe("goes");
  });

  it("pluralises the last word and keeps the other words as they are", () => {
    expect(applyWordForm("API key", "plural")).toBe("API keys");
  });

  it("gives a single word no plural", () => {
    expect(applyWordForm("key", "plural")).toBe("key");
  });

  it("returns the variant unchanged for base or a form it cannot take", () => {
    expect(applyWordForm("Sign in", "base")).toBe("Sign in");
    expect(applyWordForm("Sign in", "past")).toBe("Sign in");
    expect(applyWordForm("version 2", "plural")).toBe("version 2");
    expect(applyWordForm("a", "ing")).toBe("a");
  });

  it("agrees with inflectedForms for the forms it writes", () => {
    for (const variant of ["log in", "sign in", "click", "apply", "close"]) {
      for (const form of ["third", "past", "ing"] as const) {
        expect(inflectedForms(variant)).toContain(applyWordForm(variant, form));
      }
    }
  });
});

describe("applyWrittenForm", () => {
  it("puts an ending on the base's last word on the winner's last word", () => {
    expect(applyWrittenForm("data source", "datasource", "datasources")).toBe(
      "data sources",
    );
    expect(applyWrittenForm("use case", "use-case", "use-cases")).toBe(
      "use cases",
    );
    expect(
      applyWrittenForm(
        "version control",
        "version-control",
        "version-controlled",
      ),
    ).toBe("version controlled");
    expect(applyWrittenForm("file name", "filename", "file names")).toBe(
      "file names",
    );
  });

  it("keeps a first-word ending on the first word", () => {
    expect(applyWrittenForm("sign in", "log in", "logged in")).toBe(
      "signed in",
    );
    expect(applyWrittenForm("sign in", "log in", "logs in")).toBe("signs in");
    expect(applyWrittenForm("set up", "configure", "configured")).toBe(
      "set up",
    );
  });

  it("leaves a winner it cannot inflect, and the base form, alone", () => {
    expect(applyWrittenForm("the API", "use-case", "use-cases")).toBe(
      "the API",
    );
    expect(applyWrittenForm("data source", "datasource", "datasource")).toBe(
      "data source",
    );
  });
});
