/**
 * Model-checks one spec's source with tla-ts and says what the check covered and what
 * it found, in the words of the spec.
 *
 * @module
 */
import * as Tla from "tla";
import * as Shape from "./shape.ts";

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
  /** The actions that never changed anything in any reached state. */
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
const actions = (module: string) =>
  [
    ...module.matchAll(
      /^(\w+)(?:\([^)]*\))? == \w+' \\in ApplyTo\((?:Native)?(Step|Check)\d/gm,
    ),
  ].flatMap(([, name, kind]) => (kind === "Step" && name !== undefined ? [name] : []));

interface State {
  readonly fingerprint: bigint;
  readonly getRecord: () => Record<string, Tla.Value>;
  readonly getAlias: () => Record<string, Tla.Value> | undefined;
}

/**
 * Watches the states a check reaches for one that no action changes, though it is no end.
 *
 * tla-ts counts an action that writes the values a variable already has as a step, so
 * it doesn't take such a state for a deadlock.
 */
const watch = (ends: ReadonlySet<string>) => {
  // The first way each state was reached. Breadth-first search makes it a shortest one.
  const reached = new Map<
    bigint,
    {
      readonly state: State;
      readonly from: bigint | undefined;
      readonly label: string | undefined;
    }
  >();
  const left = new Set<bigint>();
  const effective = new Set<string>();
  // The actions that leave a state as it is.
  const repeated = new Map<bigint, Set<string>>();

  return {
    effective,
    graph: {
      addInitialState: (state: State) => {
        reached.set(state.fingerprint, { state, from: undefined, label: undefined });
      },
      addStep: (
        from: State,
        to: State,
        action: { readonly name: string; readonly label: string } | undefined,
      ) => {
        const name = action?.name ?? "";
        if (from.fingerprint !== to.fingerprint || ends.has(name)) {
          left.add(from.fingerprint);
          effective.add(name);
        } else {
          const names = repeated.get(from.fingerprint) ?? new Set();
          repeated.set(from.fingerprint, names.add(name));
        }
        if (!reached.has(to.fingerprint)) {
          reached.set(to.fingerprint, {
            state: to,
            from: from.fingerprint,
            label: action?.label,
          });
        }
      },
    },
    /** The shortest way to a state every action leaves as it is, if there is one. */
    stuck: () => {
      const last = [...reached.keys()].find((fingerprint) => !left.has(fingerprint));
      if (last === undefined) {
        return undefined;
      }
      const steps: Array<Tla.TraceStep> = [];
      let at: bigint | undefined = last;
      while (at !== undefined) {
        const step = reached.get(at);
        if (step === undefined) {
          break;
        }
        steps.unshift({
          action: undefined,
          label: step.label,
          state: step.state.getAlias() ?? step.state.getRecord(),
        });
        at = step.from;
      }
      return { steps, actions: [...(repeated.get(last) ?? [])] };
    },
  };
};

/** Loads what tla-ts keeps for every check that follows, which can take seconds. */
export const prepare = async () => {
  await Tla.compile({
    source: "export const holds = () => true;\n",
    fileName: "prepare.ts",
  });
};

/**
 * Compiles a spec's source from TypeScript and checks every state it can reach. Imports
 * resolve from `path`, which doesn't have to hold the same source. With `only`, it
 * checks these rules and no others, deadlocks included.
 */
export const check = async (
  source: string,
  path: string,
  only?: ReadonlyArray<string>,
): Promise<Run> => {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  try {
    const spec = await Tla.compile({ source, fileName: path });
    const config = Tla.parseConfig(spec.config);
    // tla-ts leaves deadlocks out of a TypeScript check unless asked. A spec ends where one
    // of its actions calls `process.exit()`, and any other state without a next one is a
    // fault.
    config.checkDeadlock = only === undefined;
    const original = renamed(source);
    if (only !== undefined) {
      config.invariants = config.invariants.filter((name) =>
        only.includes(original(name)),
      );
      config.properties = config.properties.filter((name) =>
        only.includes(original(name)),
      );
    }
    const printed: Array<string> = [];
    const seen = watch(Shape.ends(source));
    // With several workers, tla-ts 0.0.24 fails on some specs that one worker checks.
    const result = await Tla.check({
      ...spec,
      config,
      workers: 1,
      stateGraph: seen.graph,
      onPrint: (line) => printed.push(line),
    });
    const notes: ReadonlyArray<string> =
      "notes" in spec && Array.isArray(spec.notes) ? spec.notes.map(String) : [];
    const module = spec.loadModule("ProgramCode") ?? "";
    const message =
      result.failure === undefined ? undefined : reason(result.failure.message);
    const { violation } = result;
    const cuts = [...config.constraints, ...config.actionConstraints].map(original);
    // A state whose only other steps a constraint cuts off looks like a deadlock.
    const stuck =
      result.status === "success" && cuts.length === 0 && only === undefined
        ? seen.stuck()
        : undefined;
    const isUnfinished =
      (result.status === "success" && result.queuedStates > 0) ||
      (result.status === "error" && (message ?? "tla-ts").includes("tla-ts"));

    return {
      status: isUnfinished
        ? "unfinished"
        : result.status === "success"
          ? stuck === undefined
            ? "passed"
            : "broke"
          : result.status === "error"
            ? "threw"
            : "broke",
      broke:
        stuck === undefined
          ? (
              violation?.properties ?? (violation === undefined ? [] : [violation.name])
            ).map(original)
          : ["deadlock"],
      message: isUnfinished
        ? (message ?? `the search stopped with ${result.queuedStates} states left`)
        : message,
      steps: trace(stuck?.steps ?? violation?.trace ?? result.failure?.trace ?? []),
      ending:
        stuck === undefined
          ? ending(violation)
          : `then only ${stuck.actions.map(original).join(" and ")} can run, and changes nothing`,
      states: result.distinctStates,
      depth: result.depth,
      milliseconds: elapsed(),
      rules: [...config.invariants, ...config.properties].map(original),
      idle: actions(module).flatMap((name) =>
        seen.effective.has(name) ? [] : [original(name)],
      ),
      skipped: [
        ...cuts.map(
          (cut) =>
            `${cut} cuts the search off, which hides broken rules and deadlocks past it. Put the bound into the guards of the actions`,
        ),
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
