/**
 * Model-checks the repository's `*.tla.ts` specs with tla-ts, and checks that each spec
 * would still notice the faults it is there for and still describes the code it covers.
 *
 * A spec says all of that in its module comment:
 *
 * ```ts
 * /**
 *  * Run dispatch in @mori/core's Notebook.
 *  *
 *  * @covers packages/@mori-core/src/Notebook.ts#make.dispatch 3f2a9c1e5b7d0a4e
 *  * @bounds two runs, one restart
 *  * @omits the document, which dispatch only passes on
 *  * @mutation dropsFence cancelledRunNeverStarts the check that a run was cancelled
 *  * @finding slowStop everyRunEnds an engine that never stops keeps its run open
 *  * @module
 *  *\/
 * const variant = "none" as "none" | "dropsFence" | "slowStop";
 * ```
 *
 * The run checks the spec as it is, and once more for each `@mutation` and `@finding`
 * with `variant` set to its name, which must break the rule it names. The rule
 * `deadlock` is a state that no action changes and that is not an end, which a spec marks
 * with an action that calls `process.exit()`. Every rule needs a
 * mutation, and every action has to change something at least once. A spec tagged `@tier full`,
 * and the bounds behind `const tier = "quick" as "quick" | "full"`, wait for `--full`.
 * `--full-since <commit>` runs them for the specs that changed since the commit. Changed
 * code brings its spec along, since `--sync` records it there.
 *
 * `@covers` names a declaration by its name, or by the names around it where that is not
 * unique, and its fingerprint ignores comments and layout. Without `#`, it covers the
 * whole file. Once you have read a changed declaration against the spec, `--sync`
 * records its fingerprint. It changes only the specs named on the command line.
 *
 * `--probe` looks further, by hand and slowly. It drops each condition of each action in
 * turn and lists the rules that no such change breaks. Those are leads to read, so they
 * don't fail the run.
 *
 * The exit status is 0 if everything passed, 1 if a check, a variant or a fingerprint
 * failed, and 2 if something could not run and nothing failed.
 *
 * tla-ts runs on Node only, so run this file with `node`, never `bun`.
 *
 * @example
 * ```sh
 * node scripts/verify.ts
 * node scripts/verify.ts packages/@mori-core/specs/RunDispatch.tla.ts
 * node scripts/verify.ts --variant dropsFence packages/@mori-core/specs/RunDispatch.tla.ts
 * node scripts/verify.ts --full --jobs 4 --limit 600
 * node scripts/verify.ts --full-since origin/main
 * node scripts/verify.ts --shard 1/2
 * node scripts/verify.ts --probe --jobs 8 --limit 20
 * node scripts/verify.ts --drift
 * node scripts/verify.ts --sync packages/@mori-core/specs/RunDispatch.tla.ts
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as NodeUtil from "node:util";
import * as Covers from "./verify/covers.ts";
import type * as Model from "./verify/model.ts";
import * as Pool from "./verify/pool.ts";
import * as Probe from "./verify/probe.ts";
import * as Shape from "./verify/shape.ts";
import * as Spec from "./verify/spec.ts";

const root = NodeUrl.fileURLToPath(new URL("../", import.meta.url));

/**
 * The specs named on the command line, or every `*.tla.ts` file git does not ignore, as
 * paths from the repository root.
 */
export const specs = (named: ReadonlyArray<string>): ReadonlyArray<string> =>
  named.length > 0
    ? named.map((file) => NodePath.relative(root, NodePath.resolve(file)))
    : NodeChildProcess.execFileSync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "*.tla.ts"],
        { cwd: root, encoding: "utf8" },
      )
        .split("\n")
        .filter((file) => file !== "" && !file.startsWith("scripts/fixtures/"));

/**
 * The specs of shard `index` out of `count`, which take about as long as any other
 * shard's. Checking a spec as written takes about as long as ten of its variants.
 */
export const shard = (
  files: ReadonlyArray<string>,
  index: number,
  count: number,
): ReadonlyArray<string> => {
  const weighed = files
    .map((file) => {
      const { variants } = Spec.read(
        NodeFs.readFileSync(NodePath.join(root, file), "utf8"),
      );
      return { file, weight: 10 + variants.length };
    })
    .sort((a, b) => b.weight - a.weight || (a.file < b.file ? -1 : 1));
  const loads = Array.from({ length: count }, () => 0);
  return weighed.flatMap(({ file, weight }) => {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + weight;
    return lightest === index - 1 ? [file] : [];
  });
};

/** Something that keeps a run from passing. */
export interface Problem {
  /** `failed` proves a fault, and `unrunnable` leaves the question open. */
  readonly kind: "failed" | "unrunnable";
  readonly message: string;
}

const failed = (message: string): Problem => ({ kind: "failed", message });
const unrunnable = (message: string): Problem => ({ kind: "unrunnable", message });

const outcome = (run: Model.Run) => {
  switch (run.status) {
    case "passed":
      return "breaks nothing";
    case "broke":
      return `breaks ${run.broke.join(" and ")}`;
    case "threw":
      return `throws ${run.message}`;
    case "unfinished":
      return `did not finish: ${run.message}`;
  }
};

/** What is wrong with a spec, given how the check of it as written ended. */
export const judge = (header: Spec.Header, run: Model.Run): ReadonlyArray<Problem> => {
  if (run.status === "unfinished") {
    return [unrunnable(`the check ${outcome(run)}`)];
  }
  if (run.status !== "passed") {
    return [failed(`the spec ${outcome(run)}`)];
  }
  return [
    ...run.skipped.map((note) => failed(`the check left something out: ${note}`)),
    ...run.idle.map((action) =>
      failed(
        `${action} never changes anything, so the spec says nothing about what follows it`,
      ),
    ),
    ...(run.rules.length === 0 ? [failed("the spec exports no rule")] : []),
    ...run.rules
      .filter(
        (rule) =>
          !header.variants.some(
            (variant) => variant.kind === "mutation" && variant.rule === rule,
          ),
      )
      .map((rule) =>
        failed(`no @mutation breaks ${rule}, so nothing shows it can fail`),
      ),
    ...header.variants
      .filter(({ rule }) => rule !== "deadlock" && !run.rules.includes(rule))
      .map(({ name, rule }) =>
        failed(`${name} names ${rule}, which is no rule of the spec`),
      ),
  ];
};

/** Why a variant did not do what its tag says, or undefined when it did. */
export const judgeVariant = (
  { kind, name, rule, why }: Spec.Variant,
  run: Model.Run,
): Problem | undefined => {
  if (run.status === "unfinished") {
    return unrunnable(`${name} ${outcome(run)}`);
  }
  if (run.status === "broke" && run.broke.includes(rule)) {
    return undefined;
  }
  return failed(
    kind === "mutation"
      ? `${name} ${outcome(run)} instead of ${rule}, so the spec no longer catches the loss of: ${why}`
      : run.status === "passed"
        ? `${name} no longer reproduces the limit "${why}". Make ${rule} permanent: let the spec take this path without the variant, and drop the @finding`
        : `${name} ${outcome(run)} instead of ${rule}, so it no longer shows the limit: ${why}`,
  );
};

/** What {@link verify} checks and how. */
export interface Options {
  /** Paths from `base`. */
  readonly files: ReadonlyArray<string>;
  /** Whether to check `@tier full` specs and full bounds too, or the files to do so for. */
  readonly full: boolean | ReadonlySet<string>;
  /** Checks only this variant of each spec. */
  readonly variant: string | undefined;
  /** Runs the checks. */
  readonly pool: Pool.Pool;
  /** The directory that specs and the code they cover resolve against. */
  readonly base: string;
  readonly write: (line: string) => void;
}

/** What a run found out about one spec. */
export interface Result {
  readonly file: string;
  /** Undefined when the spec waits for `--full`. */
  readonly run: Model.Run | undefined;
  readonly mutations: number;
  readonly findings: number;
  readonly problems: ReadonlyArray<Problem>;
}

const seconds = (run: Model.Run) => `${(run.milliseconds / 1000).toFixed(1)} s`;

/** The counterexample as numbered calls, each with the variables it changed. */
const story = (run: Model.Run): ReadonlyArray<string> => [
  ...run.steps.flatMap(({ action, changed }, index) => [
    `     ${index}. ${action}`,
    ...changed.map((change) => `          ${change}`),
  ]),
  ...(run.ending === undefined ? [] : [`     ${run.ending}`]),
];

/** Checks the specs with their variants, and compares them with the code they cover. */
export const verify = (options: Options): Promise<ReadonlyArray<Result>> => {
  const { base, pool, write } = options;
  const report = (
    ok: boolean,
    line: string,
    problems: ReadonlyArray<Problem>,
    run: Model.Run,
  ) => {
    write(`${ok ? "ok  " : "FAIL"} ${line}`);
    for (const { message } of problems) {
      write(`     ${message}`);
    }
    if (!ok) {
      story(run).forEach((step) => write(step));
    }
  };

  const one = async (file: string): Promise<Result> => {
    const path = NodePath.resolve(base, file);
    const source = NodeFs.readFileSync(path, "utf8");
    const header = Spec.read(source);
    const full =
      typeof options.full === "boolean" ? options.full : options.full.has(file);
    const problems: Array<Problem> = [
      ...header.problems.map(failed),
      ...Covers.drift(file, base).map(({ kind, message }) =>
        kind === "changed" ? failed(message) : unrunnable(message),
      ),
    ];
    const chosen = header.variants.filter(
      ({ name }) => options.variant === undefined || name === options.variant,
    );
    const result = (
      run: Model.Run | undefined,
      variants: ReadonlyArray<Spec.Variant>,
    ) => ({
      file,
      run,
      mutations: variants.filter(({ kind }) => kind === "mutation").length,
      findings: variants.filter(({ kind }) => kind === "finding").length,
      problems,
    });

    if (problems.length > 0) {
      write(`FAIL ${file}`);
      problems.forEach(({ message }) => write(`     ${message}`));
    }
    if (header.full && !full) {
      write(`skip ${file}  checked with --full`);
      return result(undefined, []);
    }

    const asWritten = await pool.check({
      source:
        full && Spec.hasFullBounds(source) ? Spec.swap(source, "tier", "full") : source,
      path,
      weight: Number.MAX_SAFE_INTEGER - source.length,
    });
    const found = [
      ...judge(header, asWritten),
      ...Shape.problems(source, asWritten.rules).map(failed),
    ];
    problems.push(...found);
    report(
      found.length === 0,
      `${file}  ${asWritten.states} states, depth ${asWritten.depth}, ${asWritten.rules.length} rules, ${seconds(asWritten)}`,
      found,
      asWritten,
    );
    // A spec that fails as written fails the same way in most of its variants.
    if (asWritten.status !== "passed") {
      return result(asWritten, []);
    }

    await Promise.all(
      chosen.map(async (variant) => {
        const job = {
          source: Spec.swap(source, "variant", variant.name),
          path,
          weight: asWritten.milliseconds,
        };
        // A variant may break other rules too, and a check of them all stops at the one
        // it happens to find first. Only a rule that holds needs to know what broke.
        const alone =
          variant.rule === "deadlock"
            ? undefined
            : await pool.check({ ...job, only: [variant.rule] });
        const run =
          alone === undefined || alone.status === "passed"
            ? await pool.check(job)
            : alone;
        const problem = judgeVariant(variant, run);
        if (problem !== undefined) {
          problems.push(problem);
        }
        report(
          problem === undefined,
          `${file}  ${variant.kind} ${variant.name} ${outcome(run)}, ${seconds(run)}`,
          problem === undefined ? [] : [problem],
          run,
        );
      }),
    );
    return result(asWritten, chosen);
  };

  return Promise.all(options.files.map(one));
};

/** The exit status for what a run found. A proven fault outweighs an open question. */
export const status = (problems: ReadonlyArray<Problem>) => {
  if (problems.some(({ kind }) => kind === "failed")) {
    return 1;
  }
  return problems.length > 0 ? 2 : 0;
};

/** The results as a Markdown table. */
export const table = (results: ReadonlyArray<Result>) =>
  [
    "## Models",
    "",
    "| Spec | States | Rules | Mutations | Findings | Time | Result |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ...results.map(({ file, run, mutations, findings, problems }) => {
      const name = NodePath.basename(file, ".tla.ts");
      const verdict = ["passed", "failed", "could not run"][status(problems)];
      return run === undefined
        ? `| ${name} | | | | | | ${problems.length > 0 ? verdict : "waits for a full run"} |`
        : `| ${name} | ${run.states} | ${run.rules.length} | ${mutations} | ${findings} | ${seconds(run)} | ${verdict} |`;
    }),
    "",
  ].join("\n");

/** Reports only what changed in covered code, without checking a model. */
const drift = (files: ReadonlyArray<string>) => {
  const problems = files.flatMap((file) =>
    Covers.drift(file, root).map(({ kind, message }) => {
      process.stdout.write(`FAIL ${file}\n     ${message}\n`);
      return kind === "changed" ? failed(message) : unrunnable(message);
    }),
  );
  return status(problems);
};

/** Lists the rules that notice none of the conditions an action could lose. */
const probe = async (files: ReadonlyArray<string>, pool: Pool.Pool, jobs: number) => {
  const check = (file: string, source: string, only: ReadonlyArray<string>) =>
    pool.check({ source, path: NodePath.join(root, file), weight: 1, only });
  const written = await Promise.all(
    files.map(async (file) => {
      const source = NodeFs.readFileSync(NodePath.join(root, file), "utf8");
      const run = await pool.check({
        source,
        path: NodePath.join(root, file),
        weight: 2,
      });
      return { file, source, rules: run.rules, status: run.status };
    }),
  );
  const skipped = written.filter(({ status: ended }) => ended !== "passed");
  for (const { file, status: ended } of skipped) {
    process.stdout.write(
      `skip ${file}  ${ended} as written, so its changes say nothing\n`,
    );
  }
  const sound = written.filter(({ status: ended }) => ended === "passed");
  await Probe.run(sound, jobs, check, ({ file, changes, open, unbroken }) => {
    const unknown = open === 0 ? "" : `, ${open} without an answer`;
    process.stdout.write(
      `${unbroken.length === 0 ? "ok  " : "look"} ${file}  ${changes} changes${unknown}\n${unbroken
        .map((rule) => `     no change breaks ${rule}\n`)
        .join("")}`,
    );
  });
  return skipped.length > 0 ? 2 : 0;
};

/** The specs that differ from those of `commit`. */
const changed = (commit: string): ReadonlySet<string> =>
  new Set(
    NodeChildProcess.execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", commit, "--", "*.tla.ts"],
      { cwd: root, encoding: "utf8" },
    ).split("\n"),
  );

const positive = (value: string, flag: string) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${flag} takes a whole number above 0`);
  }
  return number;
};

const part = (value: string) => {
  const [, index, count] = /^(\d+)\/(\d+)$/.exec(value) ?? [];
  const [at, of] = [Number(index), Number(count)];
  if (!(at >= 1 && at <= of)) {
    throw new Error("--shard takes <index>/<count>, such as 1/2");
  }
  return [at, of] as const;
};

const main = async (args: Array<string>) => {
  const { values, positionals } = NodeUtil.parseArgs({
    args,
    allowPositionals: true,
    options: {
      drift: { type: "boolean", default: false },
      probe: { type: "boolean", default: false },
      sync: { type: "boolean", default: false },
      full: { type: "boolean", default: false },
      "full-since": { type: "string" },
      variant: { type: "string" },
      shard: { type: "string" },
      jobs: { type: "string" },
      limit: { type: "string", default: "300" },
    },
  });
  const listed = specs(positionals);
  const missing = listed.filter(
    (file) => !NodeFs.existsSync(NodePath.join(root, file)),
  );

  if (missing.length > 0) {
    throw new Error(`no spec at ${missing.join(", ")}`);
  }
  const files =
    values.shard === undefined ? listed : shard(listed, ...part(values.shard));

  if (files.length === 0) {
    throw new Error("there is no spec to check");
  }
  if (values.sync) {
    if (positionals.length === 0) {
      throw new Error("name each spec you checked against its covered code");
    }
    const reasons = files.flatMap((file) => {
      const found = Covers.sync(file, root);
      if (found.length === 0) {
        process.stdout.write(`synced ${file}\n`);
      }
      return found.map((reason) => `${file} is as it was: ${reason}`);
    });
    if (reasons.length > 0) {
      throw new Error(reasons.join("\n"));
    }
    return 0;
  }
  if (values.drift) {
    return drift(files);
  }

  const { variant, "full-since": since } = values;
  const has = (file: string) =>
    Spec.read(NodeFs.readFileSync(NodePath.join(root, file), "utf8")).variants.some(
      ({ name }) => name === variant,
    );
  if (variant !== undefined && !files.some(has)) {
    throw new Error(`no spec named here has a variant ${variant}`);
  }

  // A developer's machine has other work, and a CI runner has only this.
  const cores = NodeOs.availableParallelism();
  const started = performance.now();
  const usual =
    process.env["CI"] === undefined ? Math.max(1, Math.floor(cores / 4)) : cores;
  const wanted = values.jobs === undefined ? usual : positive(values.jobs, "--jobs");
  const jobs = Math.min(wanted, Pool.capacity());
  if (jobs < wanted) {
    process.stdout.write(`${jobs} checks at once, as many as the memory here holds\n`);
  }
  await using pool = Pool.make(jobs, positive(values.limit, "--limit"));
  if (values.probe) {
    return await probe(files, pool, jobs);
  }
  const results = await verify({
    files,
    full: values.full || since === undefined ? values.full : changed(since),
    variant,
    pool,
    base: root,
    write: (text) => process.stdout.write(`${text}\n`),
  });
  const problems = results.flatMap((result) => result.problems);
  const summary = process.env["GITHUB_STEP_SUMMARY"];

  if (process.env["GITHUB_ACTIONS"] !== undefined) {
    for (const { file, problems: found } of results) {
      for (const { message } of found) {
        const text = message.replaceAll("%", "%25").replaceAll("\n", "%0A");
        process.stdout.write(`::error file=${file}::${text}\n`);
      }
    }
  }

  if (summary !== undefined) {
    NodeFs.appendFileSync(summary, table(results));
  }
  const time = `${Math.round((performance.now() - started) / 1000)} s`;
  process.stdout.write(
    problems.length === 0
      ? `${results.length} specs passed in ${time}\n`
      : `${problems.length} problems in ${results.filter((result) => result.problems.length > 0).length} of ${results.length} specs, in ${time}\n`,
  );
  return status(problems);
};

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `could not run: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  });
}
