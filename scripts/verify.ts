/**
 * Model-checks the repository's `*.tla.ts` specs with tla-ts, or with `--drift` lists
 * the commits that changed a spec's covered code since the commit it was last checked
 * against.
 *
 * A spec names the code it describes in its module comment, and `--drift` reads those
 * tags:
 *
 * ```ts
 * /**
 *  * Run dispatch in @mori/core's Notebook.
 *  *
 *  * @covers packages/@mori-core/src/Notebook.ts
 *  * @sync 6f5c55d
 *  * @module
 *  *\/
 * ```
 *
 * tla-ts runs on Node only, so run this file with `node`, never `bun`.
 *
 * @example
 * ```sh
 * node scripts/verify.ts
 * node scripts/verify.ts packages/@mori-core/specs/RunDispatch.tla.ts
 * node scripts/verify.ts --drift
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as Tla from "tla";

const root = NodeUrl.fileURLToPath(new URL("../", import.meta.url));

const git = (...args: Array<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/** The files and the commit a spec's module comment says it describes. */
export interface Header {
  readonly covers: ReadonlyArray<string>;
  /** The commit at which someone last confirmed the spec describes its covered files. */
  readonly sync: string | undefined;
}

/** Reads the `@covers` and `@sync` tags of a spec's source. */
export const header = (source: string): Header => ({
  covers: [...source.matchAll(/@covers (\S+)/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  ),
  sync: /@sync ([0-9a-f]{7,40})\b/.exec(source)?.[1],
});

/**
 * The specs named on the command line, or every tracked `*.tla.ts` file, as paths from
 * the repository root.
 */
export const specs = (named: ReadonlyArray<string>): ReadonlyArray<string> =>
  named.length > 0
    ? named.map((file) => NodePath.relative(root, NodePath.resolve(file)))
    : git("ls-files", "*.tla.ts")
        .split("\n")
        .filter((file) => file !== "" && !file.startsWith("scripts/fixtures/"));

/** How one spec's check ended. */
export interface Outcome {
  readonly file: string;
  readonly status: Tla.CheckStatus;
  readonly distinct: number;
  readonly depth: number;
  readonly milliseconds: number;
  /** The rule that failed, when one did. */
  readonly rule: string | undefined;
  /** Each step of the counterexample as its action with arguments, then what changed. */
  readonly steps: ReadonlyArray<Step>;
  /** The evaluation error, when the check failed with one. */
  readonly message: string | undefined;
}

/** One step of a counterexample. */
export interface Step {
  /** The action and its arguments, such as `cancel("r2")`, or `init` for the first. */
  readonly action: string;
  /** The variables the step changed, each as `name = value`. */
  readonly changed: ReadonlyArray<string>;
}

// A label reads `accept("r2") line 1031, col 16 to ... of module ProgramCode`. The
// location points into the generated module, so only the call is kept.
const action = (label: string | undefined) =>
  label === undefined ? "init" : label.replace(/ line \d+, col \d+ to .*$/, "");

const trace = (steps: ReadonlyArray<Tla.TraceStep>): ReadonlyArray<Step> =>
  steps.map((step, index) => {
    const before = steps[index - 1]?.state ?? {};
    const changed = Object.entries(step.state).flatMap(([name, value]) => {
      const shown = Tla.formatValue(value);
      const previous = before[name];

      return previous !== undefined && Tla.formatValue(previous) === shown
        ? []
        : [`${name} = ${shown}`];
    });

    return { action: index === 0 ? "init" : action(step.label), changed };
  });

/** Compiles the spec at `file` from TypeScript and checks every state it can reach. */
export const check = async (file: string): Promise<Outcome> => {
  const started = performance.now();
  const path = NodePath.resolve(root, file);
  const spec = await Tla.compile({
    source: NodeFs.readFileSync(path, "utf8"),
    fileName: path,
  });
  const result = await Tla.check(spec);

  return {
    file,
    status: result.status,
    distinct: result.distinctStates,
    depth: result.depth,
    milliseconds: Math.round(performance.now() - started),
    rule: result.violation?.name,
    steps: trace(result.violation?.trace ?? result.failure?.trace ?? []),
    message: result.failure?.message,
  };
};

/** The commits since the spec's `@sync` commit that touched the files it covers. */
export const drift = (file: string): ReadonlyArray<string> => {
  const covered = header(NodeFs.readFileSync(NodePath.resolve(root, file), "utf8"));

  if (covered.sync === undefined) {
    return ["the spec names no @sync commit"];
  }

  if (covered.covers.length === 0) {
    return ["the spec names no @covers file"];
  }

  return git("log", "--format=%h %s", `${covered.sync}..HEAD`, "--", ...covered.covers)
    .split("\n")
    .filter(Boolean);
};

const print = (outcome: Outcome) => {
  const seconds = (outcome.milliseconds / 1000).toFixed(1);
  process.stdout.write(
    `${outcome.status === "success" ? "ok  " : "FAIL"} ${outcome.file}  ${outcome.status}, ` +
      `${outcome.distinct} states, depth ${outcome.depth}, ${seconds} s\n`,
  );

  if (outcome.rule !== undefined) {
    process.stdout.write(`     ${outcome.rule} is violated:\n`);
  }

  if (outcome.message !== undefined) {
    process.stdout.write(`     ${outcome.message}\n`);
  }

  outcome.steps.forEach((step, index) => {
    process.stdout.write(`     ${index}. ${step.action}\n`);

    for (const change of step.changed) {
      process.stdout.write(`          ${change}\n`);
    }
  });
};

const main = async (args: ReadonlyArray<string>) => {
  const named = args.filter((arg) => !arg.startsWith("--"));

  if (args.includes("--drift")) {
    for (const file of specs(named)) {
      for (const commit of drift(file)) {
        process.stdout.write(
          `::warning file=${file}::${file} may be out of date: ${commit}\n`,
        );
      }
    }

    return 0;
  }

  let failed = false;

  for (const file of specs(named)) {
    const outcome = await check(file);
    print(outcome);
    failed ||= outcome.status !== "success";
  }

  return failed ? 1 : 0;
};

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
