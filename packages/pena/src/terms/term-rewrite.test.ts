import { describe, expect, it } from "vitest";
import { rewriteTerm } from "./term-rewrite.js";

describe("rewriteTerm", () => {
  it("keeps the writer's word ending", () => {
    expect(rewriteTerm("logged in", "log in", "sign in")).toBe("signed in");
    expect(rewriteTerm("logging in", "log in", "sign in")).toBe("signing in");
    expect(rewriteTerm("logs in", "log in", "sign in")).toBe("signs in");
  });

  it("puts a single token's ending on the winner's last word", () => {
    expect(rewriteTerm("use-cases", "use-case", "use case")).toBe("use cases");
    expect(rewriteTerm("datasources", "datasource", "data source")).toBe(
      "data sources",
    );
    expect(
      rewriteTerm("version-controlled", "version-control", "version control"),
    ).toBe("version controlled");
    expect(
      rewriteTerm("version-controlling", "version-control", "version control"),
    ).toBe("version controlling");
    expect(rewriteTerm("file names", "file name", "filename")).toBe(
      "filenames",
    );
  });

  it("puts the plural of a one-word base on the winner's last word", () => {
    // Pins today's behaviour: "logins" for "log in" gives "log ins".
    expect(rewriteTerm("logins", "login", "log in")).toBe("log ins");
  });

  it("keeps an ending on the first of several words there", () => {
    expect(rewriteTerm("logged in", "log in", "sign in")).toBe("signed in");
    expect(rewriteTerm("logged-in", "log in", "sign in")).toBe("signed in");
    expect(rewriteTerm("loggedin", "log in", "sign in")).toBe("signed in");
    expect(rewriteTerm("setting up", "set up", "configure")).toBe(
      "configuring",
    );
  });

  it("keeps a leading capital", () => {
    expect(rewriteTerm("Logged in", "log in", "sign in")).toBe("Signed in");
    expect(rewriteTerm("Login", "login", "log in")).toBe("Log in");
    expect(rewriteTerm("Use-cases", "use-case", "use case")).toBe("Use cases");
  });

  it("gives the winner as written for the base form", () => {
    expect(rewriteTerm("login", "login", "log in")).toBe("log in");
    expect(rewriteTerm("log in", "login", "Log In")).toBe("Log In");
  });

  it("handles irregular pasts", () => {
    expect(rewriteTerm("set up", "set up", "configure")).toBe("configure");
    expect(rewriteTerm("configured", "configure", "set up")).toBe("set up");
    expect(rewriteTerm("wrote", "write", "type")).toBe("typed");
  });

  it("pluralises the last word", () => {
    expect(rewriteTerm("access tokens", "access token", "API key")).toBe(
      "API keys",
    );
  });

  it("returns the winner when it cannot take the form", () => {
    expect(rewriteTerm("access tokens", "access token", "API")).toBe("API");
    expect(rewriteTerm("logged in", "log in", "v2")).toBe("v2");
  });

  it("returns the winner when the written form is not recognised", () => {
    expect(rewriteTerm("sign in", "log in", "log in")).toBe("log in");
  });

  it("changes no other capitals", () => {
    expect(rewriteTerm("LOGGED IN", "log in", "sign in")).toBe("Signed in");
    expect(rewriteTerm("logged in", "log in", "Sign in")).toBe("Sign in");
    expect(rewriteTerm("Logged in", "log in", "SSH in")).toBe("SSH in");
  });

  it("does not split a surrogate pair in the first letter", () => {
    const wide = String.fromCodePoint(0x1d4d0);
    expect(rewriteTerm(wide, "log in", wide + "x")).toBe(wide + "x");
  });
});
