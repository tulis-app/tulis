import { expectFasterThan } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { noteSpelling } from "./note-spelling.js";

describe("noteSpelling", () => {
  it("reads a GitHub alert marker as written", () => {
    expect(noteSpelling("github-alert", "> [!note]")).toBe("> [!note]");
    expect(noteSpelling("github-alert", "> [!NOTE]")).toBe("> [!NOTE]");
    expect(noteSpelling("github-alert", ">[!Warning]")).toBe(">[!Warning]");
    expect(noteSpelling("github-alert", "  > [!warning] extra")).toBe(
      "> [!warning]",
    );
  });

  it("rejects what is not an alert marker", () => {
    expect(noteSpelling("github-alert", "> [!]")).toBeUndefined();
    expect(noteSpelling("github-alert", "> [!no te]")).toBeUndefined();
    expect(noteSpelling("github-alert", "> [!note")).toBeUndefined();
    expect(noteSpelling("github-alert", "[!note]")).toBeUndefined();
    expect(noteSpelling("github-alert", "> **Note:**")).toBeUndefined();
    expect(noteSpelling("github-alert", `> [!${"a".repeat(21)}]`)).toBe(
      undefined,
    );
    expect(noteSpelling("github-alert", `> [!${"a".repeat(20)}]`)).toBe(
      `> [!${"a".repeat(20)}]`,
    );
  });

  it("reads Hugo shortcode markers with matching brackets", () => {
    expect(noteSpelling("hugo-shortcode", "{{< note >}}")).toBe("{{< note >}}");
    expect(noteSpelling("hugo-shortcode", "{{% note %}}")).toBe("{{% note %}}");
    expect(noteSpelling("hugo-shortcode", "{{<note>}}")).toBe("{{<note>}}");
    expect(noteSpelling("hugo-shortcode", "  > {{% warning %}} text")).toBe(
      "{{% warning %}}",
    );
    expect(noteSpelling("hugo-shortcode", "{{< alert-box >}}")).toBe(
      "{{< alert-box >}}",
    );
  });

  it("rejects mismatched or odd shortcodes", () => {
    expect(noteSpelling("hugo-shortcode", "{{< note %}}")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", "{{% note >}}")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", '{{< note title="x" >}}')).toBe(
      undefined,
    );
    expect(noteSpelling("hugo-shortcode", "{{< /note >}}")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", "{{< 1note >}}")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", "note {{< note >}}")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", `{{< ${"a".repeat(32)} >}}`)).toBe(
      undefined,
    );
  });

  it("reads a directive marker", () => {
    expect(noteSpelling("directive", ":::note")).toBe(":::note");
    expect(noteSpelling("directive", ":::warning Title")).toBe(":::warning");
    expect(noteSpelling("directive", "  :::tip-box{x}")).toBe(":::tip-box");
    expect(noteSpelling("directive", ":::")).toBeUndefined();
    expect(noteSpelling("directive", "::: note")).toBeUndefined();
    expect(noteSpelling("directive", "> :::note")).toBeUndefined();
  });

  it("fails a marker with a backtick, so no backtick reaches a code span", () => {
    expect(noteSpelling("github-alert", "> [!no`te]")).toBeUndefined();
    expect(noteSpelling("hugo-shortcode", "{{< no`te >}}")).toBeUndefined();
    expect(noteSpelling("directive", ":::no`te")).toBe(":::no");
    expect(noteSpelling("directive", "`:::note")).toBeUndefined();
  });

  it("looks only at the first 200 characters", () => {
    const padded = " ".repeat(200) + "> [!note]";
    expect(noteSpelling("github-alert", padded)).toBeUndefined();
    const edge = " ".repeat(190) + "> [!note]";
    expect(noteSpelling("github-alert", edge)).toBe("> [!note]");
    // A marker cut by the limit is not a marker.
    const cut = " ".repeat(195) + "> [!note]";
    expect(noteSpelling("github-alert", cut)).toBeUndefined();
  });

  it("handles a huge line in linear time", () => {
    const line = "{{<" + " ".repeat(8_000_000) + "note >}}";
    const alerts = ">" + "[!".repeat(2_000_000);
    // Marker after eight million leading spaces: the line is cut first, so this is all blanks.
    const spaced = " ".repeat(8_000_000) + "> [!note]";
    expect(noteSpelling("hugo-shortcode", line)).toBeUndefined();
    expect(noteSpelling("github-alert", alerts)).toBeUndefined();
    expect(noteSpelling("github-alert", spaced)).toBeUndefined();
    // Alone on a quiet Mac: about 0.2 ms. The limit is at least 20 times that.
    expectFasterThan(
      () => {
        noteSpelling("hugo-shortcode", line);
        noteSpelling("github-alert", alerts);
        noteSpelling("github-alert", spaced);
      },
      10,
      { label: "huge lines", runs: 3 },
    );
  });

  it("ignores other syntaxes", () => {
    expect(noteSpelling("blockquote-label", "> [!note]")).toBeUndefined();
    expect(noteSpelling("", ":::note")).toBeUndefined();
    expect(noteSpelling("constructor", ":::note")).toBeUndefined();
  });
});
