import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "@effect/vitest";
import * as Verify from "./verify.ts";
import * as Covers from "./verify/covers.ts";
import * as Pool from "./verify/pool.ts";
import * as Probe from "./verify/probe.ts";
import * as Shape from "./verify/shape.ts";
import * as Spec from "./verify/spec.ts";

const lamp = "scripts/fixtures/Lamp.tla.ts";
const code = "scripts/fixtures/lamp.ts";

let base: string;

const write = (file: string, text: string) => {
  const path = NodePath.join(base, file);
  NodeFs.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFs.writeFileSync(path, text);
};

/** Copies a file of the repository into `base`, with each text replaced by the other. */
const copy = (file: string, ...changes: ReadonlyArray<readonly [string, string]>) => {
  const source = NodeFs.readFileSync(file, "utf8");
  write(
    file,
    changes.reduce((text, [from, to]) => {
      expect(text).toContain(from);
      return text.replace(from, to);
    }, source),
  );
};

beforeEach(() => {
  base = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-verify-"));
});

afterEach(() => {
  NodeFs.rmSync(base, { recursive: true, force: true });
});

const header = (...lines: ReadonlyArray<string>) =>
  Spec.read(["/**", ...lines.map((line) => ` * ${line}`), " */"].join("\n"));

/** The fingerprint of a declaration in `machine.ts`, or why it has none. */
const cover = (symbol: string) => {
  const result = Covers.fingerprint({ file: "machine.ts", symbol }, base);
  return result.found ? result.value : result.reason;
};

let pool: Pool.Pool;

beforeAll(() => {
  pool = Pool.make(2, 50);
});

afterAll(() => pool[Symbol.asyncDispose]());

/** Checks the lamp in `base`. */
const run = async (options: Partial<Verify.Options> = {}) => {
  const lines: Array<string> = [];
  const [result] = await Verify.verify({
    files: [lamp],
    full: false,
    variant: undefined,
    pool,
    base,
    write: (line) => lines.push(line),
    ...options,
  });
  const problems = result?.problems ?? [];
  return {
    result,
    output: lines.join("\n"),
    messages: problems.map(({ message }) => message),
    status: Verify.status(problems),
  };
};

const command = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync("node", ["scripts/verify.ts", ...args], {
    encoding: "utf8",
  });

describe("a spec's module comment", () => {
  it("names the covered code, the bounds and what the model leaves out", () => {
    const read = header(
      "Run dispatch in",
      "@mori/core's Notebook.",
      "",
      "@covers src/Notebook.ts#make.dispatch 0123456789abcdef",
      "@covers src/executions.ts",
      "@bounds two runs",
      "@omits the document",
      "@tier full",
      "@module",
    );

    expect(read).toEqual({
      covers: [
        {
          file: "src/Notebook.ts",
          symbol: "make.dispatch",
          fingerprint: "0123456789abcdef",
        },
        { file: "src/executions.ts", symbol: undefined, fingerprint: undefined },
      ],
      variants: [],
      full: true,
      problems: [],
    });
  });

  it("reads a variant whose reason runs over two lines", () => {
    const source = [
      "/**",
      " * @mutation dropsFence cancelledRunNeverStarts the check that a run",
      " *   was cancelled",
      " */",
      'const variant = "none" as',
      '  | "none"',
      '  | "dropsFence";',
    ].join("\n");

    expect(Spec.read(source).variants).toEqual([
      {
        kind: "mutation",
        name: "dropsFence",
        rule: "cancelledRunNeverStarts",
        why: "the check that a run was cancelled",
      },
    ]);
    expect(Spec.swap(source, "variant", "dropsFence")).toContain(
      'const variant = "dropsFence" as',
    );
  });

  it("reports a misspelled tag and the ones that are missing", () => {
    expect(header("@mutaton a b c").problems).toEqual([
      "`@mutaton` is no tag of a spec's module comment",
      "the module comment has no @covers: name the code the spec describes",
      "the module comment has no @bounds: say how far the check looks",
      "the module comment has no @omits: say what the model leaves out and why that is safe",
    ]);
  });
});

/** What a small spec with this rule could pass without proving. */
const problems = (rule: string, ...lines: ReadonlyArray<string>) =>
  Shape.problems(
    [
      'const variant = "none" as "none" | "bad";',
      "let n = 0;",
      "export const tick = () => { n += 1; };",
      "let wrong = false;",
      'let phase: "on" | "off" | "lost" = "on";',
      ...lines,
      `export const rule = () => ${rule};`,
    ].join("\n"),
    ["rule"],
  ).map((problem) => problem.split(", so ")[0]);
/** An action of that spec. */
const step = (...body: ReadonlyArray<string>) =>
  `export const step = () => { ${body.join(" ")} };`;

describe("a rule that only its mutation can break", () => {
  it("is one that reads the variant", () => {
    expect(problems('variant !== "bad" && n < 3', step("n += 1;"))).toEqual([
      "rule reads `variant`",
    ]);
  });

  it("is one that reads what only a variant writes, however it is written", () => {
    const only = [
      "rule reads `wrong`, which only a variant changes (`wrong` from `variant`)",
    ];

    for (const body of [
      ['if (variant === "bad") { wrong = true; }'],
      ['if (variant !== "bad") { return; }', "wrong = true;"],
      ['if (n > 1 && variant === "bad") { wrong = true; }'],
      ['wrong = wrong || variant === "bad";'],
      ['wrong = variant === "bad" ? true : wrong;'],
      ['const isBad = variant === "bad";', "if (isBad) { wrong = true; }"],
    ]) {
      expect(problems("!wrong", step(...body))).toEqual(only);
    }
    expect(
      problems(
        "!wrong",
        "const spoil = () => { wrong = true; };",
        step('if (variant === "bad") { spoil(); }'),
      ),
    ).toEqual(only);
  });

  it("is one that waits for a value only a variant sets", () => {
    expect(
      problems(
        'phase !== "lost"',
        step('phase = "off";', 'if (variant === "bad") { phase = "lost"; }'),
      ),
    ).toEqual([
      'rule looks for `phase` to be "lost", which only a variant sets (`phase` from `variant`)',
    ]);
  });

  it("is one that a variant reaches through other names, which the message tells", () => {
    const flag = "let flag = false;";
    const through = "(`wrong` from `flag` from `variant`)";

    for (const [way, ...lines] of [
      [
        through,
        flag,
        step("wrong = flag;"),
        'export const mark = () => { flag = variant === "bad"; };',
      ],
      [
        through,
        flag,
        step("if (flag) { wrong = true; }"),
        'export const mark = () => { flag = variant === "bad"; };',
      ],
      [
        "(`wrong` from `variant`)",
        "const set = (value: boolean) => { wrong = value; };",
        step('set(variant === "bad");'),
      ],
      [
        "(`wrong` from `variant`)",
        'const isBad = () => { return variant === "bad"; };',
        step("wrong = isBad();"),
      ],
      ["(`wrong` from `variant`)", step('wrong = Boolean(Number(variant === "bad"));')],
      [
        "(`wrong` from `held` from `variant`)",
        "const held = { a: false, b: false };",
        step("wrong = held.a;"),
        'export const hold = (at: "a" | "b") => { held[at] = n > 1 && variant === "bad"; };',
      ],
      [
        "(`wrong` from `marks` from `variant`)",
        "const marks = new Set<number>();",
        step("wrong = marks.has(n);"),
        'export const mark = () => { if (variant === "bad") { marks.add(n); } };',
      ],
      // Neither of two flags that copy each other changes first.
      [
        through,
        flag,
        step("wrong = flag;"),
        'export const mark = () => { flag = wrong || variant === "bad"; };',
      ],
    ] as const) {
      expect(problems("!wrong", ...lines)).toEqual([
        `rule reads \`wrong\`, which only a variant changes ${way}`,
      ]);
    }
    expect(
      problems(
        "isFine() && n < 9",
        "const isFine = () => !wrong;",
        step("n += 1;", 'wrong = variant === "bad";'),
      ),
    ).toEqual([
      "rule asks for `isFine()`, which is always the same without a variant (`wrong` from `variant`)",
    ]);
  });

  it("is not one that something else can still break", () => {
    for (const [rule, ...lines] of [
      // One call, one branch or one write that no variant decides is enough.
      [
        "!wrong",
        "const set = (value: boolean) => { wrong = value; };",
        step('set(variant === "bad");', "set(n > 2);"),
      ],
      [
        "!wrong",
        "let flag = false;",
        step('flag = variant === "bad";', "wrong = flag || n > 2;"),
      ],
      [
        "!wrong",
        "let flag = false;",
        step(
          'if (variant === "bad") { flag = true; }',
          "flag = n > 1;",
          "wrong = flag;",
        ),
      ],
      [
        "!wrong",
        step("switch (variant) {", 'case "none":', 'case "bad": wrong = true; }'),
      ],
      [
        "!wrong",
        "const held = new Map<string, boolean>();",
        step("fill(held);", 'wrong = held.has("a");'),
      ],
      // An exemption that only a variant grants leaves the rest of the rule.
      ["n < 3 || wrong", step("n += 1;", 'wrong = variant === "bad";')],
      [
        'n < 3 || phase === "lost"',
        step("n += 1;", 'if (variant === "bad") { phase = "lost"; }'),
      ],
      // Nothing changes it, which is no work of a variant.
      ["!wrong", step("n += 1;", "wrong = false;")],
    ] as const) {
      expect(problems(rule, ...lines)).toEqual([]);
    }
  });

  it("is not one that reads what the state shows, whatever led there", () => {
    expect(
      problems(
        "!wrong",
        step(
          'if (n > 2 && variant !== "bad") { return; }',
          "n += 1;",
          "wrong = n > 3;",
        ),
      ),
    ).toEqual([]);
  });

  it("is not one that calls a decision of the code whose guard a variant drops", () => {
    expect(
      problems(
        "allowed() || n < 3",
        'const allowed = () => variant === "bad" || n < 2;',
        step("if (allowed()) { n += 1; }"),
      ),
    ).toEqual([]);
  });

  it("keeps ends apart from changes, and what rules read in the view", () => {
    expect(
      problems("n < 3", step("n = 1;", "if (n === 9) { process.exit(); }")),
    ).toEqual([
      "step can call `process.exit()` and also changes state, which hides deadlocks. Exit in an action that does nothing else",
    ]);
    expect(
      problems(
        "n < 3",
        step("n += 1;", 'phase = "off";'),
        "/** @view */",
        "export const view = () => phase;",
      ),
    ).toEqual(["rule reads `n`, which the @view view leaves out"]);
  });
});

describe("the probe", () => {
  const source = [
    'const variant = "none" as "none" | "bad";',
    "let n = 0;",
    "let wrong = false;",
    "const limit = 3;",
    "const isLow = () => { if (n > 9) { return false; } return true; };",
    "export const add = () => {",
    '  if (n >= limit || wrong || variant === "bad") { return; }',
    "  n += 1;",
    "  if (n > 1 && n < 3) { wrong = false; }",
    "};",
    "export const stops = () => { if (n === limit) { process.exit(); } };",
    "export const few = () => n <= limit;",
    "export const low = () => isLow();",
  ].join("\n");

  it("drops one condition of an action at a time, and none that a variant names", () => {
    const changes = Probe.changes(source, ["few", "low"]);

    expect(changes.map(({ name }) => name)).toEqual([
      "line 7: n >= limit",
      "line 9: n > 1",
      "line 9: n < 3",
    ]);
    expect(changes[0]?.source).toContain('if (false || wrong || variant === "bad")');
    expect(changes[1]?.source).toContain("if (true && n < 3)");
  });

  it("names the rules that no change breaks, and counts the ones without an answer", async () => {
    const results: Array<Probe.Result> = [];
    const asked: Array<ReadonlyArray<string>> = [];
    const answers = [
      { status: "broke", broke: ["few"] },
      { status: "passed", broke: [] },
      { status: "unfinished", broke: [] },
      { status: "passed", broke: [] },
    ] as const;

    await Probe.run(
      [{ file: "A.tla.ts", source, rules: ["few", "low"] }],
      1,
      (_file, _source, rules) => {
        asked.push(rules);
        const answer = answers[asked.length - 1] ?? { status: "threw", broke: [] };
        return Promise.resolve({
          ...answer,
          message: undefined,
          steps: [],
          ending: undefined,
          states: 1,
          depth: 1,
          milliseconds: 1,
          rules: [],
          idle: [],
          skipped: [],
        });
      },
      (result) => results.push(result),
    );

    expect(asked).toEqual([["few", "low"], ["low"], ["low"], ["low"]]);
    expect(results).toMatchObject([
      { file: "A.tla.ts", changes: 3, open: 1, unbroken: ["low"] },
    ]);
  });
});

describe("covered code", () => {
  const machine = [
    "export class Queue {",
    "  take() { return 1; }",
    "}",
    "export const make = () => {",
    "  // Takes one.",
    "  const take = () => { return 2; };",
    "  const limit = 3;",
    "  return { take, limit };",
    "};",
    "export const other = () => { const limit = 4; return limit; };",
    "",
  ].join("\n");
  it("changes its fingerprint with its tokens, not with layout or comments", () => {
    write("machine.ts", machine);
    const before = cover("make");

    write(
      "machine.ts",
      machine
        .replace("  // Takes one.\n", "")
        .replace("{ return 2; }", "{\n    return 2;\n  }"),
    );
    expect(cover("make")).toBe(before);

    write("machine.ts", machine.replace("return 2", "return 5"));
    expect(cover("make")).not.toBe(before);
  });

  it("is one declaration, so a change beside it leaves its fingerprint alone", () => {
    write("machine.ts", machine);
    const before = [cover("make.take"), cover("Queue.take"), cover("make.limit")];

    write("machine.ts", machine.replace("return 2", "return 5"));
    const after = [cover("make.take"), cover("Queue.take"), cover("make.limit")];

    expect(after[0]).not.toBe(before[0]);
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it("can't be a name that is missing or that several declarations have", () => {
    write("machine.ts", machine);

    expect(cover("give")).toBe("machine.ts has no declaration named give");
    expect(cover("limit")).toBe(
      "machine.ts has 2 declarations named limit: make.limit on line 7, other.limit on line 10",
    );
  });

  it("asks for a fresh look at the spec once it changed, until someone syncs", () => {
    copy(lamp);
    copy(code, ["on = true", "on = !on"]);

    expect(Covers.drift(lamp, base)).toEqual([
      {
        kind: "changed",
        message: `make.press in ${code} changed since the spec was checked against it. Read it against the spec, update the spec, then run \`node scripts/verify.ts --sync ${lamp}\`.`,
      },
    ]);
    Covers.sync(lamp, base);
    expect(Covers.drift(lamp, base)).toEqual([]);
  });

  it("is unresolved once it is gone, and syncing then changes nothing", () => {
    copy(lamp);
    copy(code, ["const unplug", "const pull"], ["unplug,", "unplug: pull,"]);
    const before = NodeFs.readFileSync(NodePath.join(base, lamp), "utf8");

    // The field that is left under the name is not the function the spec covers.
    write(
      code,
      NodeFs.readFileSync(NodePath.join(base, code), "utf8").replace(
        "unplug: pull,",
        "",
      ),
    );
    expect(Covers.drift(lamp, base)).toEqual([
      { kind: "unresolved", message: `${code} has no declaration named unplug` },
    ]);
    expect(Covers.sync(lamp, base)).toEqual([
      `${code} has no declaration named unplug`,
    ]);
    expect(NodeFs.readFileSync(NodePath.join(base, lamp), "utf8")).toBe(before);
  });
});

// Each run prepares tla-ts's runtime once, which takes seconds on a loaded machine.
describe("verify", { timeout: 60_000 }, () => {
  it("passes a spec whose rules hold and whose variants each break their own", async () => {
    copy(code);
    copy(lamp);
    const { result, messages, status } = await run();

    expect(messages).toEqual([]);
    expect(status).toBe(0);
    expect(result).toMatchObject({ mutations: 4, findings: 1, run: { states: 3 } });
    expect(result?.run?.rules).toEqual([
      "onlyLitWhilePlugged",
      "lightsUp",
      "litUntilUnplugged",
    ]);
  });

  it("tells a broken rule as the calls that lead to it", async () => {
    copy(code);
    copy(lamp, ['variant !== "staysLit"', 'variant === "staysLit"']);
    const { output, messages, status } = await run();

    expect(messages).toEqual(["the spec breaks onlyLitWhilePlugged"]);
    expect(status).toBe(1);
    expect(output).toContain(
      [
        "     1. plug",
        "          plugged = true",
        "     2. press",
        "          on = true",
        "     3. unplug",
        "          plugged = false",
      ].join("\n"),
    );
  });

  it("judges a variant by its own rule, whatever a check of all rules finds first", async () => {
    copy(code);
    copy(lamp);
    const { messages } = await run({
      pool: {
        ...pool,
        check: async (job) => {
          const found = await pool.check(job);
          return found.status === "broke" && job.only === undefined
            ? {
                ...found,
                broke: found.broke.map((rule) =>
                  rule === "deadlock" ? rule : "another",
                ),
              }
            : found;
        },
      },
    });

    expect(messages).toEqual([]);
  });

  it("fails variants that break nothing or another rule, and stale findings", async () => {
    copy(code);
    copy(
      lamp,
      ["staysLit onlyLitWhilePlugged", "staysLit litUntilUnplugged"],
      ["jams deadlock", "jams onlyLitWhilePlugged"],
      ['variant === "losesPress"', "false"],
      ['  if (variant === "replugs") {\n    on = false;\n  }\n', ""],
    );
    const { messages, status } = await run();

    expect(status).toBe(1);
    expect(messages.toSorted()).toEqual([
      "jams breaks deadlock instead of onlyLitWhilePlugged, so the spec no longer catches the loss of: a lit lamp can be unplugged",
      "losesPress breaks nothing instead of lightsUp, so the spec no longer catches the loss of: a press reaches the lamp",
      'replugs no longer reproduces the limit "plugging it in again cuts the power for a moment". Make litUntilUnplugged permanent: let the spec take this path without the variant, and drop the @finding',
      "staysLit breaks onlyLitWhilePlugged instead of litUntilUnplugged, so the spec no longer catches the loss of: unplugging turns the lamp off",
    ]);
  });

  it("fails rules no mutation breaks, actions that never happen and skipped exports", async () => {
    copy(code);
    copy(lamp, [
      "export const onlyLitWhilePlugged",
      [
        "export const melt = () => {",
        "  if (on && !plugged) {",
        "    on = false;",
        "  }",
        "};",
        "export const describe = (what: any) => {",
        "  on = what === 1;",
        "};",
        "export const observe = () => ({ on });",
        "export const alwaysTrue = () => true;",
        "export const onlyLitWhilePlugged",
      ].join("\n"),
    ]);
    const { messages, status } = await run({ variant: "staysLit" });

    expect(status).toBe(1);
    expect(messages).toEqual([
      expect.stringContaining("the check left something out: tla-ts calls no describe"),
      "melt never changes anything, so the spec says nothing about what follows it",
      "no @mutation breaks alwaysTrue, so nothing shows it can fail",
    ]);
  });

  it("finds a deadlock that an action hides by writing the same values again", async () => {
    copy(code);
    copy(lamp, ['  if (plugged && variant !== "replugs") {\n    return;\n  }\n', ""]);
    expect(await run({ variant: "jams" })).toMatchObject({ status: 0, messages: [] });

    copy(
      lamp,
      ['  if (plugged && variant !== "replugs") {\n    return;\n  }\n', ""],
      ['variant === "jams" && on', "on"],
    );
    const { output, messages, status } = await run();
    expect(status).toBe(1);
    expect(messages).toEqual(["the spec breaks deadlock"]);
    expect(output).toContain(
      [
        "     1. plug",
        "          plugged = true",
        "     2. press",
        "          on = true",
        "     then only plug can run, and changes nothing",
      ].join("\n"),
    );
  });

  it("takes a state where the spec may exit for an end", async () => {
    copy(code);
    copy(
      lamp,
      ['variant === "jams" && on', "on"],
      [
        "export const onlyLitWhilePlugged",
        [
          "const end = () => process.exit();",
          "export const stops = () => {",
          '  if (on && variant !== "jams") {',
          "    end();",
          "  }",
          "};",
          "export const onlyLitWhilePlugged",
        ].join("\n"),
      ],
    );

    expect(await run({ variant: "jams" })).toMatchObject({ status: 0, messages: [] });
  });

  it("fails a spec that cuts its search off or has a rule by decree", async () => {
    copy(code);
    copy(
      lamp,
      [
        "export const onlyLitWhilePlugged",
        [
          "/** @constraint */",
          "export const near = () => !on || plugged;",
          "let melted = false;",
          "export const neverMelts = () => !melted;",
          "export const onlyLitWhilePlugged",
        ].join("\n"),
      ],
      [
        "  plugged = false;\n",
        '  plugged = false;\n  melted = melted || variant === "staysLit";\n',
      ],
    );
    const { messages, status } = await run({ variant: "toggles" });

    expect(status).toBe(1);
    expect(messages).toEqual([
      expect.stringContaining("near cuts the search off"),
      expect.stringContaining("no @mutation breaks neverMelts"),
      expect.stringContaining(
        "neverMelts reads `melted`, which only a variant changes",
      ),
    ]);
  });

  it("could not run a spec that doesn't compile or takes too long", async () => {
    copy(code);
    copy(lamp, ["let on = false;", "let on = ;"]);
    expect(await run()).toMatchObject({
      status: 2,
      messages: [expect.stringContaining("did not finish")],
    });

    copy(lamp);
    write("scripts/fixtures/Endless.tla.ts", endless);
    await using impatient = Pool.make(1, 2);
    const stopped = await run({
      files: ["scripts/fixtures/Endless.tla.ts"],
      pool: impatient,
    });
    expect(stopped).toMatchObject({
      status: 2,
      messages: [
        "the check did not finish: it took longer than 2 s, which --limit sets",
      ],
    });
  });

  it("leaves full specs and full bounds for a full run", async () => {
    copy(code);
    copy(lamp, ["@bounds", "@tier full\n * @bounds"]);
    const skipped = await run();
    expect(skipped.output).toBe(`skip ${lamp}  checked with --full`);
    expect(skipped.status).toBe(0);

    copy(
      lamp,
      [
        "let plugged = false;",
        'const tier = "quick" as "quick" | "full";\nlet plugged = false;\nlet plugs = 0;',
      ],
      [
        "  plugged = true;",
        '  plugged = true;\n  plugs = Math.min(plugs + 1, tier === "full" ? 3 : 1);',
      ],
    );
    const quick = await run({ variant: "staysLit" });
    const full = await run({ variant: "staysLit", full: true });
    expect(quick.status).toBe(0);
    expect(full.status).toBe(0);
    expect(full.result?.run?.states).toBeGreaterThan(quick.result?.run?.states ?? 0);

    const named = await run({ variant: "staysLit", full: new Set([lamp]) });
    const other = await run({ variant: "staysLit", full: new Set([code]) });
    expect(named.result?.run?.states).toBe(full.result?.run?.states);
    expect(other.result?.run?.states).toBe(quick.result?.run?.states);
  });
});

/** Counts through far more states than a check visits in the time it gets. */
const endless = [
  "/**",
  ` * @covers ${code}#unplug d4edf1ccc649d792`,
  " * @bounds none",
  " * @omits nothing",
  " * @module",
  " */",
  "let a = 0;",
  "let b = 0;",
  "export const left = () => {",
  "  a = (a + 1) % 100000;",
  "};",
  "export const right = () => {",
  "  b = (b + 1) % 100000;",
  "};",
  "export const small = () => a < 100000 && b < 100000;",
  "",
].join("\n");

describe("a pool", { timeout: 60_000 }, () => {
  it("goes on with a new thread after a check it gave up on", async () => {
    copy(lamp);
    const path = NodePath.join(base, lamp);
    const source = NodeFs.readFileSync(path, "utf8");
    await using single = Pool.make(1, 20);
    const ended: Array<string> = [];
    const check = (name: string, text: string, weight: number) =>
      single.check({ source: text, path, weight }).then((outcome) => {
        ended.push(name);
        return outcome.status;
      });
    // The first one starts at once. The others wait, and the heaviest goes first.
    const statuses = await Promise.all([
      check("broken", "export const = ;", 0),
      check("light", source, 1),
      check("heavy", source, 2),
    ]);

    expect(statuses).toEqual(["unfinished", "passed", "passed"]);
    expect(ended).toEqual(["broken", "heavy", "light"]);

    await using impatient = Pool.make(1, 2);
    const [stopped, next] = await Promise.all([
      impatient.check({ source: endless, path, weight: 1 }),
      impatient.check({ source: "export const = ;", path, weight: 0 }),
    ]);
    expect(stopped.message).toBe("it took longer than 2 s, which --limit sets");
    expect(next.message).not.toBe(stopped.message);
  });

  it("says that a check ran out of memory and goes on with a new thread", async () => {
    copy(lamp);
    const path = NodePath.join(base, lamp);
    // tla-ts itself keeps about 255 MB.
    await using small = Pool.make(1, 50, 320);
    const [spent, next] = await Promise.all([
      small.check({ source: endless, path, weight: 1 }),
      small.check({ source: "export const = ;", path, weight: 0 }),
    ]);

    expect(spent).toMatchObject({
      status: "unfinished",
      message: "it needed more than the 320 MB of memory a check may use",
    });
    expect(next.message).toContain("declaration expected");
  });

  it("survives a thread that dies when no check runs on it", async () => {
    const threads: Array<Thread> = [];
    class Thread extends NodeEvents.EventEmitter {
      constructor() {
        super();
        threads.push(this);
        setImmediate(() => this.emit("message", "ready"));
      }
      postMessage({ source }: { source: string }) {
        if (source === "answers") {
          setImmediate(() => this.emit("message", { status: "passed" }));
        }
      }
      terminate() {
        return Promise.resolve(0);
      }
      die() {
        this.emit("error", new Error("out of memory"));
        this.emit("exit", 1);
      }
    }
    vi.resetModules();
    vi.doMock("node:worker_threads", () => ({ Worker: Thread }));
    try {
      const { make } = await import("./verify/pool.ts");
      await using single = make(1, 1);
      const check = (source: string) => single.check({ source, path: "", weight: 1 });

      expect((await check("hangs")).status).toBe("unfinished");
      threads[0]?.die();
      expect((await check("answers")).status).toBe("passed");
      threads[1]?.die();
      expect((await check("answers")).status).toBe("passed");
      expect(threads).toHaveLength(3);
    } finally {
      vi.doUnmock("node:worker_threads");
      vi.resetModules();
    }
  });

  it("leaves nothing in the temporary folder", async () => {
    copy(lamp);
    const folder = NodePath.join(base, "tmp");
    NodeFs.mkdirSync(folder);
    vi.stubEnv("TMPDIR", folder);
    try {
      await using single = Pool.make(1, 50);
      const path = NodePath.join(base, lamp);
      const { status } = await single.check({
        source: NodeFs.readFileSync(path, "utf8"),
        path,
        weight: 1,
      });
      expect(status).toBe("passed");
    } finally {
      vi.unstubAllEnvs();
    }

    expect(NodeFs.readdirSync(folder)).toEqual([]);
  });

  it("has as many threads as three quarters of the memory hold, and one at least", () => {
    expect(Pool.capacity(16 * 1024 ** 3)).toBe(6);
    expect(Pool.capacity(1024 ** 3)).toBe(1);
  });
});

describe("the summary table", () => {
  it("has a row for each spec, also for one that waits or could not run", () => {
    const passed = {
      status: "passed",
      broke: [],
      message: undefined,
      steps: [],
      ending: undefined,
      states: 12,
      depth: 3,
      milliseconds: 1500,
      rules: ["a", "b"],
      idle: [],
      skipped: [],
    } as const;
    const row = { file: "specs/A.tla.ts", run: passed, mutations: 2, findings: 1 };

    expect(
      Verify.table([
        { ...row, problems: [] },
        { ...row, problems: [{ kind: "failed", message: "" }] },
        { ...row, problems: [{ kind: "unrunnable", message: "" }] },
        { ...row, run: undefined, problems: [] },
      ])
        .split("\n")
        .slice(4, 8),
    ).toEqual([
      "| A | 12 | 2 | 2 | 1 | 1.5 s | passed |",
      "| A | 12 | 2 | 2 | 1 | 1.5 s | failed |",
      "| A | 12 | 2 | 2 | 1 | 1.5 s | could not run |",
      "| A | | | | | | waits for a full run |",
    ]);
  });
});

describe("the command", { timeout: 60_000 }, () => {
  it("exits with 2 when it could not run", () => {
    const { status, stderr } = command("scripts/fixtures/Missing.tla.ts");

    expect(status).toBe(2);
    expect(stderr).toBe("could not run: no spec at scripts/fixtures/Missing.tla.ts\n");
  });

  it("exits with 2 for a shard that holds no spec", () => {
    expect(command("--shard", "2/2", lamp)).toMatchObject({
      status: 2,
      stderr: "could not run: there is no spec to check\n",
    });
  });

  it("exits with 2 for a variant no spec has", () => {
    expect(command("--variant", "melts", lamp)).toMatchObject({
      status: 2,
      stderr: "could not run: no spec named here has a variant melts\n",
    });
  });

  it("exits with 0 when covered code is as recorded", () => {
    expect(command("--drift", lamp)).toMatchObject({ status: 0, stdout: "" });
  });
});

describe("status", () => {
  it("lets a proven fault outweigh an open question", () => {
    const failed = { kind: "failed", message: "" } as const;
    const unrunnable = { kind: "unrunnable", message: "" } as const;

    expect(Verify.status([])).toBe(0);
    expect(Verify.status([unrunnable])).toBe(2);
    expect(Verify.status([unrunnable, failed])).toBe(1);
  });
});

describe("shard", () => {
  it("gives each spec to one shard", () => {
    const all = Verify.specs([]);
    const shards = [1, 2, 3].map((index) => Verify.shard(all, index, 3));

    expect(shards.flat().toSorted()).toEqual(all.toSorted());
    expect(shards.every((files) => files.length > 0)).toBe(true);
  });
});

describe("specs", () => {
  it("lists every spec outside the fixtures, also one git does not track yet", () => {
    const added = "packages/@mori-core/specs/NotTrackedYet.tla.ts";
    let listed: ReadonlyArray<string>;
    try {
      NodeFs.writeFileSync(added, "");
      listed = Verify.specs([]);
    } finally {
      NodeFs.rmSync(added, { force: true });
    }

    expect(listed).toContain(added);

    expect(listed.length).toBeGreaterThan(0);
    expect(
      listed.every((file) =>
        /^(apps|packages)\/[^/]+\/specs\/\w+\.tla\.ts$/.test(file),
      ),
    ).toBe(true);
  });
});
