import { describe, expect, it } from "vitest";
import type { BlockBefore, CodeBlock } from "./find-code-blocks.js";
import { hasNoLanguage } from "./no-language.js";

function block(value: string, before?: BlockBefore): CodeBlock {
  return {
    fence: "backticks",
    lang: undefined,
    value,
    range: { start: 0, end: value.length },
    before,
  };
}

const none = (value: string, before?: BlockBefore): boolean =>
  hasNoLanguage(block(value, before));

const after = (onlyLine: string | undefined): BlockBefore => ({
  kind: "code",
  lang: undefined,
  onlyLine,
});

describe("rule 1: tree or diagram", () => {
  it("a folder tree has no language", () => {
    const tree = [
      "my-project/",
      "├── docs/",
      "│   ├── index.md",
      "│   └── setup.md",
      "└── README.md",
    ].join("\n");
    expect(none(tree)).toBe(true);
  });

  it("a cron diagram has no language", () => {
    const cron = [
      "# ┌───── minute (0 - 59)",
      "# │ ┌───── hour (0 - 23)",
      "# │ │ ┌───── day of month (1 - 31)",
      "# * * * command",
    ].join("\n");
    expect(none(cron)).toBe(true);
  });

  it("one drawn line in three counts, one in four does not", () => {
    expect(none("├── a\nplain b\nplain c")).toBe(true);
    expect(none("├── a\nplain b\nplain c\nplain d")).toBe(false);
  });

  it("a block of code with no box characters keeps its language", () => {
    expect(none("const tree = build();\nprint(tree);")).toBe(false);
  });
});

describe("rule 2: plain sentences", () => {
  it("a prompt sentence with names in it has no language", () => {
    expect(
      none(
        "Create a semantic model for fct_orders. Include a revenue metric that sums order_total, a count of orders, and time dimensions on order_date.",
      ),
    ).toBe(true);
  });

  it("placeholders in angle brackets do not count as symbols", () => {
    expect(
      none(
        "Create an example NPI for <full_name> in <state>, including a State Medical License Number and DEA.",
      ),
    ).toBe(true);
  });

  it("a sentence over two lines has no language", () => {
    expect(
      none("The pod runs one container for the web app\nand logs to stdout."),
    ).toBe(true);
  });

  it("a yaml block keeps its language", () => {
    expect(
      none(
        "apiVersion: v1\nkind: Pod\n# The pod runs one container for the web app and logs to stdout.",
      ),
    ).toBe(false);
  });

  it("a Ruby call keeps its language", () => {
    expect(none('Postcode.find_by(postcode: "E18QS").onspd?')).toBe(false);
    expect(
      none("appSetting = Gitlab::CurrentSettings.current_application_settings"),
    ).toBe(false);
    expect(none("User.billable.count")).toBe(false);
    expect(
      none("Geo::ProjectRepositoryRegistry.failed.find_each do |registry|"),
    ).toBe(false);
  });

  it("a method call inside a long enough sentence keeps its language", () => {
    expect(
      none("We ask the model whether user.valid? holds for every single row."),
    ).toBe(false);
    expect(
      none("We read the value from list[0].name() for every single row now."),
    ).toBe(false);
  });

  it("a function call or a scope keeps its language", () => {
    expect(
      none("We need to call run(now) on every single row in the table."),
    ).toBe(false);
    expect(
      none("We need to use Foo::Bar on every single row in the table."),
    ).toBe(false);
  });

  it("templates keep their language", () => {
    expect(
      none("{% docs order_total_cents %}\nThe total of every order in cents."),
    ).toBe(false);
    expect(
      none(
        '{{ index $values "B" }} CPU usage for {{ index $labels "instance" }} over the last 5 minutes.',
      ),
    ).toBe(false);
  });

  it("a test line keeps its language", () => {
    const line = "it { expect(described_class.new(user)).to be_allowed }";
    expect(none(line + "\n" + line)).toBe(false);
  });

  it("seven words ending with a full stop keep their language", () => {
    expect(none("Open the page and press the button.")).toBe(false);
    expect(none("Open the page and press the big button.")).toBe(true);
  });

  it("needs the sentence to end with . ? or !", () => {
    expect(none("Open the page and press the big button now")).toBe(false);
    expect(none("Do you want to press the big button now?")).toBe(true);
    expect(none("Open the page and press the big button now!")).toBe(true);
  });

  it("more than two code symbols keep the language", () => {
    expect(
      none("Open the page and press the big button now = a + b * c."),
    ).toBe(false);
    expect(none("Open the page and press the big button now = a + b.")).toBe(
      true,
    );
  });

  it("a line that starts like a list or a prompt keeps its language", () => {
    expect(none("- Open the page and press the big button now.")).toBe(false);
    expect(none("$ Open the page and press the big button now.")).toBe(false);
  });

  it("two key lines keep the language, one does not", () => {
    expect(
      none("Note: open the page and press the big button.\nthen wait."),
    ).toBe(true);
    expect(
      none("Note: open the page\nand: press the big button then wait."),
    ).toBe(false);
  });

  it("curly apostrophes and hyphens are part of a word", () => {
    const apostrophe = String.fromCodePoint(0x2019);
    expect(
      none(`It${apostrophe}s a well-known fact for every single one.`),
    ).toBe(true);
  });
});

describe("rule 3: kubectl status lines", () => {
  it("one status line has no language", () => {
    expect(none("configmap/nginxconfigmap created")).toBe(true);
  });

  it("several status lines have no language", () => {
    expect(none("service/zk-hs created\nstatefulset.apps/zk created")).toBe(
      true,
    );
  });

  it("a quoted name and a two-word status work", () => {
    expect(none('daemonset "<daemonset-name>" rolled back')).toBe(true);
    expect(none("deployment.apps/web condition met")).toBe(true);
  });

  it("one line that is not a status line keeps the language", () => {
    expect(none("service/zk-hs created\nkubectl get pods")).toBe(false);
    expect(none("service/zk-hs created now")).toBe(false);
    expect(none("service/zk-hs")).toBe(false);
    expect(none('daemonset "x rolled back')).toBe(false);
    expect(none("a/ created")).toBe(false);
  });

  it("a command keeps its language", () => {
    expect(none("kubectl config use-context")).toBe(false);
  });
});

describe("rule 4: host names", () => {
  it("a list of hosts has no language", () => {
    expect(
      none(
        "zk-0.zk-hs.default.svc.cluster.local\nzk-1.zk-hs.default.svc.cluster.local\nzk-2.zk-hs.default.svc.cluster.local",
      ),
    ).toBe(true);
  });

  it("a trailing dot and a port are allowed", () => {
    expect(none("db.example.com.\ncache.example.com:6379")).toBe(true);
  });

  it("one line is not a list", () => {
    expect(none("zk-0.zk-hs.default.svc.cluster.local")).toBe(false);
  });

  it("two parts, capitals, empty parts or odd ports keep the language", () => {
    expect(none("example.com\nexample.org")).toBe(false);
    expect(none("Db.example.com\ncache.example.com")).toBe(false);
    expect(none("db..example.com\ncache.example.com")).toBe(false);
    expect(none("db.example.com:abc\ncache.example.com")).toBe(false);
    expect(none("db.example.com:\ncache.example.com")).toBe(false);
    expect(none("db.example.com\ncache.example.com extra")).toBe(false);
  });
});

describe("rule 5: metric lines", () => {
  const metric =
    'cloudprovider_gce_api_request_duration_seconds { request = "instance_list"}';

  it("metric lines have no language", () => {
    expect(none([metric, metric, metric].join("\n"))).toBe(true);
  });

  it("numbers after the braces are allowed, up to two", () => {
    expect(none("a_b{x} 1.5e+3\na_b{y} 2 3")).toBe(true);
    expect(none("a_b{x} 1 2 3\na_b{y} 2 3")).toBe(false);
    expect(none("a_b{x} 1x\na_b{y} 2")).toBe(false);
    expect(none("a_b{x}1\na_b{y} 2")).toBe(false);
  });

  it("a single line keeps its language", () => {
    expect(none('up{instance="demo:9090",job="node"}')).toBe(false);
    expect(none("flask_app_cpu_usage{}")).toBe(false);
    expect(none(metric)).toBe(false);
  });

  it("a name without an underscore, or a call inside the braces, keeps it", () => {
    expect(none("up{a=1}\nup{b=2}")).toBe(false);
    expect(none("a_b{rate(x)}\na_b{y}")).toBe(false);
    expect(none("a_b{x\na_b{y}")).toBe(false);
    expect(none("_a_b{x}\na_b{y}")).toBe(false);
    expect(none("a_b (x)\na_b{y}")).toBe(false);
  });
});

describe("rule 6: only numbers", () => {
  it("a line of numbers has no language", () => {
    expect(none("1572524345, 1572524375, 1572524404")).toBe(true);
    expect(none("+1.5 -2\n3,4")).toBe(true);
  });

  it("a letter keeps the language", () => {
    expect(none("1572524345, 1572524375, x")).toBe(false);
    expect(none("1 2\n3 e")).toBe(false);
  });
});

describe("rule 7: HL7 messages", () => {
  it("a segment line has no language", () => {
    expect(
      none("PV1|1|O|OutpatientDept^101^HospitalA||||123456^Smith^Jane"),
    ).toBe(true);
    expect(none("MSH … ADT^A08")).toBe(true);
    expect(none("MSH… ADT^A08")).toBe(true);
    expect(none("PID^1")).toBe(true);
  });

  it("a name that only starts like a segment keeps the language", () => {
    expect(none("MSHX|1")).toBe(false);
    expect(none("PIDX 1")).toBe(false);
    expect(none("msh|1")).toBe(false);
  });
});

describe("rule 8: error message", () => {
  it("a forbidden message has no language", () => {
    expect(
      none(
        'persistentvolumeclaims "pvc-quota-demo-2" is forbidden: exceeded quota: object-quota-demo',
      ),
    ).toBe(true);
  });

  it("an access message in any letter case has no language", () => {
    expect(
      none(
        "Access denied: BigQuery BigQuery: Permission denied while getting Drive credentials.",
      ),
    ).toBe(true);
    expect(none("The name already exists")).toBe(true);
    expect(none("The value is invalid")).toBe(true);
    expect(none("The connection was refused")).toBe(true);
  });

  it("the phrase must be whole words", () => {
    expect(none("it_is forbidden")).toBe(false);
    expect(none("this is forbiddenx")).toBe(false);
    expect(none("the is forbidden_x")).toBe(false);
  });

  it("only the first line counts", () => {
    expect(none("Something happened\nAccess denied")).toBe(false);
  });

  it("a call or a scope in the first line keeps the language", () => {
    expect(none("check(x) is forbidden")).toBe(false);
    expect(none("Foo::Bar is forbidden")).toBe(false);
  });
});

describe("rule 9: output right after a command", () => {
  it("output after a bare command line has no language", () => {
    expect(
      none("Name:         example", after("kubectl describe devicetaintrules")),
    ).toBe(true);
    expect(none("Name:         example", after("$ kubectl get pods"))).toBe(
      true,
    );
    expect(none("x", after("pnpm"))).toBe(true);
    expect(none("x", after("grafana-cli plugins ls"))).toBe(true);
  });

  it("every listed command word counts", () => {
    for (const word of [
      "kubectl",
      "curl",
      "dbt",
      "helm",
      "docker",
      "git",
      "npm",
      "npx",
      "pnpm",
      "yarn",
      "terraform",
      "aws",
      "az",
      "gcloud",
      "grafana-cli",
      "go",
      "python",
      "python3",
      "pip",
      "make",
    ]) {
      expect(none("x: y", after(word + " run"))).toBe(true);
    }
  });

  it("a word that only starts like a command keeps the language", () => {
    expect(none("x: y", after("kubectlx get"))).toBe(false);
    expect(none("x: y", after("gop run"))).toBe(false);
    expect(none("x: y", after("$kubectl get"))).toBe(false);
  });

  it("a block after a block with two command lines keeps the language", () => {
    expect(none("x: y", after(undefined))).toBe(false);
  });

  it("a tagged block before is not this rule's concern", () => {
    expect(
      none("x: y", { kind: "code", lang: "bash", onlyLine: "kubectl get" }),
    ).toBe(false);
  });

  it("a paragraph before is not this rule's concern", () => {
    expect(none("x: y", { kind: "text", lastLine: "kubectl get pods" })).toBe(
      false,
    );
  });
});

describe("rule edges", () => {
  const eightWords = "Open the page and press the big button now";

  it("box characters run from U+2500 to U+257F", () => {
    const at = (code: number): string => String.fromCodePoint(code) + " a";
    expect(none(at(0x2500))).toBe(true);
    expect(none(at(0x257f))).toBe(true);
    expect(none(at(0x24ff))).toBe(false);
    expect(none(at(0x2580))).toBe(false);
  });

  it("each code symbol counts, three of them keep the language", () => {
    for (const symbol of "{}[]<>=$;|\\#*/~^@&+") {
      const three = `${eightWords} ${symbol} ${symbol} ${symbol}.`;
      expect(none(three)).toBe(false);
      expect(none(`${eightWords} ${symbol}.`)).toBe(true);
    }
  });

  it("each line start that marks code keeps the language", () => {
    for (const start of "-*$>#{[<") {
      expect(none(`${start} ${eightWords}.`)).toBe(false);
    }
  });

  it("placeholders may hold spaces, dashes, digits and underscores", () => {
    for (const name of ["a b", "a-b", "a_b", "a1"]) {
      expect(
        none(`Create an example for <${name}> and <${name}> in a big state.`),
      ).toBe(true);
    }
    expect(none("Create an example for <> and <> in a big state now.")).toBe(
      false,
    );
  });

  it("apostrophes and hyphens join a word, so short text stays short", () => {
    const curly = String.fromCodePoint(0x2019);
    expect(none("Don't can't won't isn't it.")).toBe(false);
    expect(
      none(`Don${curly}t can${curly}t won${curly}t isn${curly}t it.`),
    ).toBe(false);
    expect(none("a-b c-d e-f g-h.")).toBe(false);
  });

  it("key lines may hold dots and dashes, or end the line", () => {
    const tail = "Open the page and press the big button.";
    expect(none(`see.page: ${tail}\nsee.more: now.`)).toBe(false);
    expect(none(`my-key: ${tail}\nmy-other: now.`)).toBe(false);
    expect(none(`First:\nSecond:\n${tail}`)).toBe(false);
    expect(none(`a:b\nc:d\n${tail}`)).toBe(true);
  });

  it("text in parentheses is not a call", () => {
    expect(none(`${eightWords} (maybe).`)).toBe(true);
  });

  it("a method call after a bracket or a name keeps the language", () => {
    expect(none(`Do you know if (a).valid? ${eightWords}.`)).toBe(false);
    expect(none(`Do you know if list[0].valid? ${eightWords}.`)).toBe(false);
    expect(none("Do you want to press the big button now.?")).toBe(true);
  });

  it("every status word counts, a stray character after a quote does not", () => {
    for (const word of [
      "created",
      "configured",
      "deleted",
      "unchanged",
      "patched",
      "labeled",
      "annotated",
      "scaled",
      "exposed",
      "replaced",
      "serverside-applied",
      "condition met",
      "cordoned",
      "drained",
      "evicted",
      "tainted",
      "untainted",
      "restarted",
      "rolled back",
    ]) {
      expect(none(`node/a-b ${word}`)).toBe(true);
    }
    expect(none('daemonset "x"Xcreated')).toBe(false);
  });

  it("metric names may start with a colon and hold colons", () => {
    expect(none(":a_b{x}\n:a_b{y}")).toBe(true);
    expect(none("a:b_c{x}\na:b_c{y}")).toBe(true);
  });

  it("metric numbers may use E and a minus sign", () => {
    expect(none("a_b{x} 1E5\na_b{y} 2")).toBe(true);
    expect(none("a_b{x} 1e-5\na_b{y} -2")).toBe(true);
  });

  it("a metric label list stops at the first closing brace", () => {
    expect(none("a_b{x}{y} 1\na_b{z}")).toBe(false);
    expect(none("a_b{(x}\na_b{y}")).toBe(false);
    expect(none("a_b{x)}\na_b{y}")).toBe(false);
  });

  it("a number line may hold dots", () => {
    expect(none("1.5\n2.5")).toBe(true);
  });

  it("every health record segment counts", () => {
    for (const segment of [
      "MSH",
      "PID",
      "PV1",
      "OBR",
      "OBX",
      "ORC",
      "EVN",
      "NK1",
      "AL1",
      "DG1",
      "SCH",
      "MSA",
    ]) {
      expect(none(`${segment}|1|x`)).toBe(true);
    }
  });

  it("each error phrase counts, in any letter case", () => {
    expect(none("Permission denied")).toBe(true);
    expect(none("Access denied")).toBe(true);
    expect(none("THE NAME ALREADY EXISTS")).toBe(true);
    expect(none("x-is forbidden")).toBe(true);
  });
});

describe("other blocks", () => {
  it("code keeps its language", () => {
    expect(none("python -m pip install dbt-hive")).toBe(false);
    expect(none("GET /Patient?_cursor=abc123xyz")).toBe(false);
    expect(none("const x = 1;")).toBe(false);
  });

  it("an empty block is not decided here", () => {
    expect(none("")).toBe(false);
    expect(none("\n  \n")).toBe(false);
  });
});

describe("the size cap", () => {
  it("a 20,000 character tree has no language, 20,001 does", () => {
    const line = "├── file.md\n";
    const tree = line.repeat(Math.floor(20_000 / line.length));
    const exact = tree + "x".repeat(20_000 - tree.length);
    expect(exact).toHaveLength(20_000);
    expect(none(exact)).toBe(true);
    expect(none(exact + "x")).toBe(false);
  });
});
