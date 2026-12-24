/**
 * Model-checks one spec's source with tla-ts and says what the check covered and what
 * it found, in the words of the spec.
 *
 * @module
 */
import * as Tla from "tla";

/** One step of a counterexample. */
interface Step {
  /** The action and its arguments, such as `cancel("r2")`, or `init` for the first. */
  readonly action: string;
  /** The variables the step changed, each as `name = value`. */
  readonly changed: ReadonlyArray<string>;
}

/** How one check ended. */
export interface Run {
  /**
   * `passed` visited every state and broke nothing, `broke` broke a rule, and `threw`
   * ran into an error the spec's code throws. An `unfinished` check proves nothing.
   */
  readonly status: "passed" | "broke" | "threw" | "unfinished";
  /** The rules a `broke` counterexample violates. `deadlock` stands for a deadlock. */
  readonly broke: ReadonlyArray<string>;
  /** The error, unless the check passed or broke a rule. */
  readonly message: string | undefined;
  readonly steps: ReadonlyArray<Step>;
  /** How the counterexample goes on after its last step, when it never ends. */
  readonly ending: string | undefined;
  readonly states: number;
  readonly depth: number;
  readonly milliseconds: number;
  /** Every rule the check evaluated. */
  readonly rules: ReadonlyArray<string>;
  /** The actions no reached state could take. */
  readonly idle: ReadonlyArray<string>;
  /** What tla-ts says it left out or checked only in part. */
  readonly skipped: ReadonlyArray<string>;
}

/** A run that ended before it could prove or break anything. */
export const unfinished = (message: string, milliseconds: number): Run => ({
  status: "unfinished",
  broke: [],
  message,
  steps: [],
  ending: undefined,
  states: 0,
  depth: 0,
  milliseconds,
  rules: [],
  idle: [],
  skipped: [],
});

const isExported = (source: string, name: string) =>
  new RegExp(`\\bexport\\b.*\\b${name}\\b`).test(source);

// tla-ts numbers an export whose name its own modules use, so `r` becomes `r_1`.
const renamed = (source: string) => (name: string) => {
  const original = name.replace(/_\d+$/, "");
  return !isExported(source, name) && isExported(source, original) ? original : name;
};

// A label reads `accept("r2") line 1031, col 16 to ... of module ProgramCode`. The
// location points into the generated module, so only the call is kept.
const call = (label: string) => label.replace(/ line \d+, col \d+ to .*$/, "");

const notation = new Map([
  ["[", "{ "],
  ["]", " }"],
  [" |->", ":"],
  [":>", "=>"],
  [" @@", ","],
  ["<<", "["],
  [">>", "]"],
  ["TRUE", "true"],
  ["FALSE", "false"],
  ["Null", "null"],
  ["Undefined", "undefined"],
]);

/** Writes a value the way TypeScript does, with maps as `(key => value, ...)`. */
const show = (value: Tla.Value) =>
  Tla.formatValue(value).replaceAll(
    /"(?:[^"\\]|\\.)*"|\[|\]| \|->|:>| @@|<<|>>|\b(?:TRUE|FALSE|Null|Undefined)\b/g,
    (token) => notation.get(token) ?? token,
  );

const trace = (steps: ReadonlyArray<Tla.TraceStep>): ReadonlyArray<Step> =>
  steps.map((step, index) => {
    const before = steps[index - 1]?.state ?? {};
    const changed = Object.entries(step.state).flatMap(([name, value]) => {
      const shown = show(value);
      const previous = before[name];
      return previous !== undefined && show(previous) === shown
        ? []
        : [`${name} = ${shown}`];
    });
    return {
      action: index === 0 || step.label === undefined ? "init" : call(step.label),
      changed,
    };
  });

const ending = (violation: Tla.Violation | undefined) => {
  if (violation?.loopStart === undefined) {
    return undefined;
  }
  return violation.loopStart >= violation.trace.length - 1
    ? "then nothing more ever happens"
    : `then it goes back to step ${violation.loopStart} and repeats`;
};

/** The error of a thrown value or failed evaluation, without TLC's words around it. */
const reason = (message: string) =>
  /second argument was:\s*"([\s\S]*)"\s*$/.exec(message)?.[1] ?? message;

// Actions and the exports that only have to not throw are both steps of the generated
// module, defined as `bump == heap' \in ApplyTo(Step8, ...)` and `... ApplyTo(Check9, ...)`.
const checksOnly = (module: string) =>
  new Set(
    [
      ...module.matchAll(
        /^(\w+)(?:\([^)]*\))? == \w+' \\in ApplyTo\((?:Native)?Check\d/gm,
      ),
    ].map((match) => match[1]),
  );

/**
 * Compiles a spec's source from TypeScript and checks every state it can reach. Imports
 * resolve from `path`, which doesn't have to hold the same source.
 */
export const check = async (source: string, path: string): Promise<Run> => {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  try {
    const spec = await Tla.compile({ source, fileName: path });
    const config = Tla.parseConfig(spec.config);
    // tla-ts leaves deadlocks out of a TypeScript check unless asked. A spec ends where one
    // of its actions calls `process.exit()`, and any other state without a next one is a
    // fault.
    config.checkDeadlock = true;
    const printed: Array<string> = [];
    // With several workers, tla-ts 0.0.24 fails on some specs that one worker checks.
    const result = await Tla.check({
      ...spec,
      config,
      workers: 1,
      coverage: 10_000,
      onPrint: (line) => printed.push(line),
    });
    const original = renamed(source);
    const notes: ReadonlyArray<string> =
      "notes" in spec && Array.isArray(spec.notes) ? spec.notes.map(String) : [];
    const module = spec.loadModule("ProgramCode") ?? "";
    const passive = checksOnly(module);
    const taken = new Map<string, number>();
    for (const { kind, label, generated } of result.coverage?.relations ?? []) {
      const name = /^\w+/.exec(label)?.[0] ?? label;
      if (kind === "next" && !passive.has(name)) {
        taken.set(name, (taken.get(name) ?? 0) + generated);
      }
    }
    const message =
      result.failure === undefined ? undefined : reason(result.failure.message);
    const { violation } = result;
    const isUnfinished =
      (result.status === "success" && result.queuedStates > 0) ||
      (result.status === "error" && (message ?? "tla-ts").includes("tla-ts"));

    return {
      status: isUnfinished
        ? "unfinished"
        : result.status === "success"
          ? "passed"
          : result.status === "error"
            ? "threw"
            : "broke",
      broke:
        violation === undefined
          ? []
          : (violation.properties ?? [violation.name]).map(original),
      message: isUnfinished
        ? (message ?? `the search stopped with ${result.queuedStates} states left`)
        : message,
      steps: trace(violation?.trace ?? result.failure?.trace ?? []),
      ending: ending(violation),
      states: result.distinctStates,
      depth: result.depth,
      milliseconds: elapsed(),
      rules: [...config.invariants, ...config.properties].map(original),
      idle: [...taken].flatMap(([name, steps]) => (steps > 0 ? [] : [original(name)])),
      skipped: [
        ...notes,
        ...printed.flatMap((line) => {
          const text = line.replaceAll(/^"|"$/g, "");
          return text.startsWith("tla-ts ") ? [text] : [];
        }),
      ],
    };
  } catch (error) {
    return unfinished(
      error instanceof Error ? error.message : String(error),
      elapsed(),
    );
  }
};
