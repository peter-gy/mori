/**
 * Model-checks the repository's `*.tla.ts` specs with tla-ts, or with `--drift` lists
 * the covered files whose contents changed since someone last checked a spec against
 * them.
 *
 * A spec names each file it describes in its module comment, with the fingerprint of
 * that file's contents when the spec was last checked against it:
 *
 * ```ts
 * /**
 *  * Run dispatch in @mori/core's Notebook.
 *  *
 *  * @covers packages/@mori-core/src/Notebook.ts 3f2a9c1e5b7d0a4e
 *  * @module
 *  *\/
 * ```
 *
 * After checking a spec against its covered files, `--sync` records their current
 * fingerprints in it. It changes only the specs named on the command line.
 *
 * tla-ts runs on Node only, so run this file with `node`, never `bun`.
 *
 * @example
 * ```sh
 * node scripts/verify.ts
 * node scripts/verify.ts packages/@mori-core/specs/RunDispatch.tla.ts
 * node scripts/verify.ts --drift
 * node scripts/verify.ts --sync packages/@mori-core/specs/RunDispatch.tla.ts
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as Tla from "tla";

const root = NodeUrl.fileURLToPath(new URL("../", import.meta.url));

const git = (...args: Array<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/** A file a spec describes, with the fingerprint it had when the spec was checked. */
export interface Covered {
  /** The file's path from the repository root. */
  readonly file: string;
  /** Undefined until someone records it with `--sync`. */
  readonly fingerprint: string | undefined;
}

const covers = /@covers[ \t]+(\S+)(?:[ \t]+([0-9a-f]{16}))?/g;

/** Reads the `@covers` tags of a spec's source. */
export const header = (source: string): ReadonlyArray<Covered> =>
  [...source.matchAll(covers)].flatMap((match) =>
    match[1] === undefined ? [] : [{ file: match[1], fingerprint: match[2] }],
  );

/** The first 16 hex digits of the SHA-256 of the file at `path`. */
export const fingerprint = (path: string) =>
  NodeCrypto.createHash("sha256")
    .update(NodeFs.readFileSync(path))
    .digest("hex")
    .slice(0, 16);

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
  // tla-ts leaves deadlocks out of a TypeScript check unless asked. A spec ends where one
  // of its actions calls `process.exit()`, and any other state without a next one is a
  // fault.
  const config = Tla.parseConfig(spec.config);
  config.checkDeadlock = true;
  const result = await Tla.check({ ...spec, config });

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

/**
 * Why the spec at `file` may no longer describe its covered files: one line for each
 * covered file that changed since the spec was checked against it, has no fingerprint,
 * or is gone. Paths resolve against `base`, the repository root by default.
 */
export const drift = (file: string, base = root): ReadonlyArray<string> => {
  const covered = header(NodeFs.readFileSync(NodePath.resolve(base, file), "utf8"));

  if (covered.length === 0) {
    return ["the spec names no @covers file"];
  }

  return covered.flatMap(({ file: path, fingerprint: recorded }) => {
    const full = NodePath.resolve(base, path);

    if (!NodeFs.existsSync(full)) {
      return [`${path} is gone`];
    }
    if (recorded === undefined) {
      return [
        `${path} has no fingerprint. Check the spec against it, then run --sync.`,
      ];
    }
    return recorded === fingerprint(full)
      ? []
      : [
          `${path} changed since the spec was checked against it. Check the spec, then run --sync.`,
        ];
  });
};

/**
 * Records the current fingerprint of every file the spec at `file` covers, once someone
 * checked the spec against them. Paths resolve against `base`.
 */
export const sync = (file: string, base = root) => {
  const path = NodePath.resolve(base, file);
  const source = NodeFs.readFileSync(path, "utf8");

  NodeFs.writeFileSync(
    path,
    source.replaceAll(
      covers,
      (_, covered: string) =>
        `@covers ${covered} ${fingerprint(NodePath.resolve(base, covered))}`,
    ),
  );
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
      for (const reason of drift(file)) {
        process.stdout.write(
          `::warning file=${file}::${file} may be out of date: ${reason}\n`,
        );
      }
    }

    return 0;
  }

  if (args.includes("--sync")) {
    if (named.length === 0) {
      process.stderr.write("Name each spec you checked against its covered files.\n");
      return 2;
    }
    for (const file of specs(named)) {
      sync(file);
      process.stdout.write(`synced ${file}\n`);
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
