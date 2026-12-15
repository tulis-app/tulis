import { describe, expect, it } from "vitest";
import { tagSentence } from "../language/tag-tokens.js";
import type { Token } from "../language/tokens.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { sentenceTags } from "../prepare/sentence-tags.js";
import { STEP_COMMAND_WORDS, stepStart } from "./step-start.js";

function stepOf(text: string): ReturnType<typeof stepStart> {
  const doc = prepareDoc("1. " + text + "\n", "markdown");
  if (doc.kind !== "prepared") {
    throw new Error("not prepared");
  }
  const sentence = doc.blocks[0]?.sentences[0];
  if (sentence === undefined) {
    throw new Error("no sentence");
  }
  return stepStart(sentence.tokens, sentenceTags(sentence), doc.parsed.source);
}

function tokenOf(text: string, kind: Token["kind"], at: number): Token {
  return {
    text,
    kind,
    placeholder: undefined,
    maskedStart: at,
    maskedEnd: at + text.length,
    source: { start: at, end: at + text.length },
  };
}

/** Builds "w1 w2 ... wN, select it" style tokens directly. */
function leadInTokens(count: number): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    tokens.push(tokenOf("on", "word", at));
    at += 3;
  }
  tokens.push(tokenOf(",", "punctuation", at));
  at += 2;
  tokens.push(tokenOf("select", "word", at));
  at += 7;
  tokens.push(tokenOf("it", "word", at));
  return tokens;
}

describe("stepStart", () => {
  it.each([
    "In this example, the following flags were used.",
    "If you use a proxy, the request fails.",
    "You can now select **Save**.",
    "In A, B, C, D, select **Save**.",
  ])("undefined: %s", (text) => {
    expect(stepOf(text)).toBeUndefined();
  });

  it.each([
    "Install the agent.",
    "Select **Save changes**.",
    "In the left sidebar, select **Settings** > **CI/CD**.",
    "In the upper-right corner, select **Edit**.",
    "If prompted, enter your password.",
    "Optional: Select **Remember me**.",
    "Optionally, run `make test`.",
    "To the right of the header, select **Delete**.",
    "On the left sidebar, expand **Advanced**.",
    "After the job finishes, check the logs.",
    "Under **Visibility**, clear the checkbox.",
    "Next, configure the runner.",
    "Note: Restart the server.",
    "Run:",
    "For **Name**, enter a name.",
    "Then, restart the service.",
    "Once the page loads, select **Next**.",
    "On the left sidebar, under **Settings**, select **General**.",
  ])("imperative: %s", (text) => {
    expect(stepOf(text)).toBe("imperative");
  });

  it.each([
    "The kubelet transitions the Pod into a terminal phase.",
    "In a large cluster with many nodes and many namespaces and several teams and many workloads, select **Save**.",
    "Optional: The setting is ignored.",
    "Optional:",
    "`kubectl` is installed.",
    "Clicking **Save** applies the change.",
    "Download options are listed below.",
    "Expiration: The token expires after a day.",
    "**Save** the file.",
  ])("other: %s", (text) => {
    expect(stepOf(text)).toBe("other");
  });

  it("imperative: Uncordon the node (a step command word)", () => {
    expect(stepOf("Uncordon the node.")).toBe("imperative");
  });

  it("undefined: only punctuation", () => {
    const tokens = [tokenOf(".", "punctuation", 0)];
    expect(stepStart(tokens, tagSentence(tokens), "")).toBeUndefined();
  });

  it("undefined: only a symbol and punctuation", () => {
    const tokens = [tokenOf(">", "symbol", 0), tokenOf(".", "punctuation", 2)];
    expect(stepStart(tokens, tagSentence(tokens), "")).toBeUndefined();
  });

  it("undefined: empty token list", () => {
    expect(stepStart([], [], "")).toBeUndefined();
  });

  it.each([
    ["a lead-in of exactly 12 counting tokens still counts", 12, "imperative"],
    ["a lead-in of 13 counting tokens does not count", 13, "other"],
  ] as const)("%s", (_label, count, expected) => {
    const tokens = leadInTokens(count);
    expect(stepStart(tokens, tagSentence(tokens), "")).toBe(expected);
  });
});

const BECOME_IMPERATIVE: readonly string[] = [
  "Hover over the **Field** field.",
  "Hover your cursor over the panel `x`.",
  "Hover the cursor over the element name `x`.",
  "Toggle between **One** and **Two** navigation.",
  "Toggle the setting to **On**.",
  "Reset the log level to `info` for now.",
  "Query the list of Pods `x`.",
  "Query `x`.",
  "Exec into the ckan pod as above",
  "Commit (save) the file.",
  "Retry only failed records after correcting the data or mapping.",
  "Separate successful, rejected, skipped, and quarantined records.",
  "Provision a production-like environment if you don't already have one.",
  "Provision New Application Infrastructure:",
  "SSH into a Rails node on your primary site, and execute the command below:",
  "Force-push the branch to your fork:",
  "Set evaluation to run every 1 minute.",
  "Set custom timing:",
  "Check network latency between the PDC agent and Tempo.",
  "Clear browser cache and cookies",
  "To inspect the full metadata file, exec into the container:",
  "**[Define the booking lifecycle](#booking-and-changes).** Choose immediate booking now.",
  "**Leave `disablePostDeployMigrations` as is.** The previous minor version is gone.",
  "**[Plan recurring visits, waitlists, and reminders](#recurring-visits-waitlists-and-reminders)** if your workflow needs them.",
  "**Investigate the alert** to determine if it's a real vulnerability.",
  "Never commit `x` to the repository.",
  "**Configure Loki**",
  "**Confirm Acknowledgements/Consents/Notifications**",
  "**Add Visit Details**",
  "**Enable enhanced mode.** `enhanced=true` if the sender supports it.",
  "**[Assign administration](#administration).** Decide who manages users.",
  "**[Define role permissions](#role-permissions).** Choose resource types.",
  "**Compare code state.** Check the commit and branch used by the job.",
  "**[Plan cutover and rehearsal](#cutover-and-rehearsal).** Decide when write authority changes.",
  "**[Plan value-based contracts](#how-will-value-based-contracts-work)** if you operate under capitation or risk-based arrangements.",
  "**Prepare the target project.** Create the project first.",
  "**Identify the owners.** List who approves changes.",
  "Under Repository Settings, manually add to your GitLab project deploy key repo.",
  "In the left sidebar, select **Settings**.",
  "If an index already exists, delete the existing index.",
  "Check boxes appear next to each row.",
  "Review logs in `/var/log/grafana` (or your configured log location).",
  "Check MySQL error logs for additional details.",
  "Check Tempo server logs for any errors related to streaming.",
  "Select Allow non-administrators access to the performance bar.",
  "Select Require fine-grained personal access tokens after a specific date.",
  "Copy OpenSSH host keys from the primary site.",
  "Review namespace creation processes",
  "Click View channel details.",
  "In the **General pipelines** section, select Allow Git push requests to the repository.",
  "Check ClickHouse is running:",
  "Update column values (for example, `x`).",
  "Run Grafana following installation instructions for your operating system.",
  "**Save the `ProjectMembership`.** The custom quota takes effect immediately on subsequent requests made by that member.",
  "**Disable selective synchronization** on the secondary site you plan to promote.",
  "Always back up the data.",
];

const STAY_OTHER: readonly string[] = [
  "Optional.",
  "(Optional) Filter by service name.",
  "Skip inviting members to the group.",
  "Preview the changes with a review app.",
  "Nudge Argo to sync the changes more quickly",
  "Then update your snapshot config:",
  "Now upload the **Data** xml files:",
  "Deploying the changes to the app",
  "Please send us your feedback",
  "In Argo CD select the `a` application and click `b` now.",
  "For **Name** only: Enter the **First** and **Last**.",
  "Resource Discovery: Scans all resource types in the source project",
  "Applicability: Evaluates FHIRPath expressions in `x` conditions here.",
  "The environment ID is in the URL: `x`.",
  "Under **Settings**:",
  "In the dialog:",
  "Permission to perform specific actions at a particular scope here",
  "Changes in CKAN will be immediate.",
  "A new transfer operation will appear below here.",
  "regions and zones are hierarchical: zones are here.",
  "Query parameters are passed in the URL.",
  "Reset tokens expire after one hour.",
  "Once the PR is merged and you are happy to proceed to production, manually run the CI job to deploy the change.",
  "Pod A, Pod B and Pod C run on the same node.",
  "Your plan, if you have one, will change.",
  "**Secure Credentials**: Never commit `agent.properties` containing real credentials to version control",
  "**Patient Communication**: Build AI-powered chatbots for patient engagement",
  "**Simplified Infrastructure**: Eliminate the need for site-to-site VPNs",
  "**Frame sequence numbers.** The `1` ahead of `H` is the frame number.",
  "**Model level** (`config`) - overrides project and target settings for a single model.",
];

describe("stepStart on real steps", () => {
  it.each(BECOME_IMPERATIVE)("imperative: %s", (text) => {
    expect(stepOf(text)).toBe("imperative");
  });

  it.each(STAY_OTHER)("other: %s", (text) => {
    expect(stepOf(text)).toBe("other");
  });
});

describe("step command words", () => {
  it("holds the listed words and not the words that must stay other", () => {
    for (const word of [
      "commit",
      "exec",
      "force-push",
      "hover",
      "provision",
      "query",
      "reset",
      "retry",
      "separate",
      "ssh",
      "toggle",
      "tail",
      "grant",
      "browse",
      "uncordon",
    ]) {
      expect(STEP_COMMAND_WORDS.has(word)).toBe(true);
    }
    for (const word of ["skip", "preview", "nudge", "filter", "deploy"]) {
      expect(STEP_COMMAND_WORDS.has(word)).toBe(false);
    }
  });
});

describe("rule A: a command word at the start", () => {
  it("reads a command word the tagger calls a noun", () => {
    expect(stepOf("Toggle the setting to **On**.")).toBe("imperative");
  });

  it("reads a tagger-list verb followed by a noun", () => {
    expect(stepOf("Check network latency between the agent and Tempo.")).toBe(
      "imperative",
    );
  });

  it("leaves a noun phrase with its own verb as other", () => {
    expect(stepOf("Query parameters are passed in the URL.")).toBe("other");
    expect(stepOf("Reset tokens expire after one hour.")).toBe("other");
  });
});

describe("rule B: command words after a lead-in or a label", () => {
  it("after a lead-in comma", () => {
    expect(stepOf("To inspect the file, exec into the container:")).toBe(
      "imperative",
    );
  });

  it("after a one-word label", () => {
    expect(stepOf("Optional: Toggle the setting to **On**.")).toBe(
      "imperative",
    );
  });
});

describe("rule D: never and always", () => {
  it("reads a base verb after never or always", () => {
    expect(stepOf("Never share the key.")).toBe("imperative");
    expect(stepOf("always back up the data.")).toBe("imperative");
  });

  it("reads a command word after never", () => {
    expect(stepOf("Never reset the password.")).toBe("imperative");
  });

  it("does not read never followed by a noun", () => {
    expect(stepOf("Never again will it fail.")).toBe("other");
  });
});

describe("rule E: a command in bold", () => {
  it("reads the text inside the bold and drops a link target", () => {
    expect(stepOf("**[Review the plan](#plan)** if you need it.")).toBe(
      "imperative",
    );
    expect(stepOf("**[Review the plan][ref]** if you need it.")).toBe(
      "imperative",
    );
  });

  it("reads underscore bold", () => {
    expect(stepOf("__Review the plan__ if you need it.")).toBe("imperative");
  });

  it("reads a bold that carries on in lowercase (a)", () => {
    expect(stepOf("**Inspect selective sync** on the site.")).toBe(
      "imperative",
    );
    expect(stepOf("**Inspect selective sync** Then wait.")).toBe("other");
    expect(stepOf("**Inspect selective sync**")).toBe("other");
  });

  it("reads a bold with a determiner, pronoun, preposition or code (b)", () => {
    expect(stepOf("**Inspect the sync.** Then wait.")).toBe("imperative");
    expect(stepOf("**Inspect `sync`.** Then wait.")).toBe("imperative");
    expect(stepOf("**Inspect sync.** Then wait.")).toBe("other");
  });

  it("keeps a single bold word as a label", () => {
    expect(stepOf("**Review** the plan.")).toBe("other");
  });

  it("keeps a bold that is not a command as other", () => {
    expect(stepOf("**The plan** is ready.")).toBe("other");
  });
});

const UNJUDGED: readonly string[] = [
  "If you're using the [Kerberos integration](x.md), you must also publish your Kerberos port (for example, `8443`).",
  "If you are signed into multiple Google accounts, you will be prompted to choose one.",
  "By default, Medplum will send a welcome email to the new user.",
  "For alerting, the timeout defined in the Grafana configuration file takes precedence.",
  "For metrics with multiple dimensions, you can split and filter the returned metrics.",
  "You can expose the Pod IP through an environment variable via the container definition.",
  "When your trial expires, your account's default plan enrollment will be a Starter plan.",
  "After submission, a confirmation popup appears.",
  "By clicking on `Sign in`, you will be redirected to AWS and asked to log in if you haven't already.",
  "Once migration is successful, you can choose to forever hide the API keys page.",
  "After reindexing the database, the version must be refreshed for all affected collations.",
  "In the preceding output, you can see that the service has several endpoints.",
  "You can also check that the token works by making an API call yourself.",
  "If successful, the secondary site is now promoted to the primary site.",
];

describe("scene-setting steps are not judged", () => {
  it.each(UNJUDGED)("undefined: %s", (text) => {
    expect(stepOf(text)).toBeUndefined();
  });

  it("L1: a lead-in with a comma and no command", () => {
    expect(stepOf("If it fails, the log shows why.")).toBeUndefined();
    expect(stepOf("If it fails the log shows why.")).toBe("other");
  });

  it("L1: only for the listed first words", () => {
    expect(stepOf("Meanwhile, the log shows why.")).toBe("other");
  });

  it("L2: you and a modal, with also or then between", () => {
    expect(stepOf("You must restart it.")).toBeUndefined();
    expect(stepOf("You then should restart it.")).toBeUndefined();
    expect(stepOf("You now can restart it.")).toBe("other");
    expect(stepOf("You restart it.")).toBe("other");
  });

  it("adverb reading: an adverb and a command after a lead-in comma", () => {
    expect(stepOf("Under Repository Settings, manually add the key.")).toBe(
      "imperative",
    );
    expect(stepOf("Under Repository Settings, manually the key.")).toBe(
      undefined,
    );
  });

  it("bold command verbs start a short bold step", () => {
    expect(stepOf("**Remove Old Keys**")).toBe("imperative");
    expect(stepOf("**Frame sequence numbers.**")).toBe("other");
  });
});
