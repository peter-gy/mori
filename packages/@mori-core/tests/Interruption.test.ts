/**
 * Interrupting a notebook command at each step it takes: while it waits for control,
 * while it waits for the notebook's lock, as the lock is handed to it, as its decision is
 * published, as its backend call begins and returns, while it forms its answer, and at
 * each early scheduler turn. Whatever step the interruption lands on, every runtime the
 * stream shows reached the backend's `start` exactly once, every runtime it shows
 * stopping reached `stop`, every answered input reached its reply, every released run
 * reached `forget`, the backend never had two commands at once, and the notebook still
 * starts, runs a cell, and stops.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import {
  body,
  cell,
  cellId,
  describe,
  lockOf,
  project,
  projectId,
  watch,
} from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = "n1";
const call = { key: null, notebookId: n1, body: {} };

type Command =
  | "start"
  | "stop"
  | "restart"
  | "interrupt"
  | "cancel"
  | "dequeue"
  | "reply"
  | "run"
  | "execute"
  | "owed start";

type Step =
  | "control"
  | "lock"
  | "call"
  | "answer"
  | "turn"
  | "grant"
  | "claim"
  | "decision"
  | "entry"
  | "exit";

/** Where a probe interrupts the issuing fiber: as an event is published, or a call begins or returns. */
type Phase = "decision" | "entry" | "exit";

/** The backend command each command makes, which a gate can hold. */
const made: Partial<Record<Command, string>> = {
  start: "start",
  stop: "stop",
  restart: "stop",
  interrupt: "interrupt",
  cancel: "cancel",
  reply: "reply",
};

/**
 * The next call of `name` waits at its start for `release`, and says when it has begun
 * and when it has returned.
 */
interface Gate {
  name: string | null;
  entered: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
  exited: Deferred.Deferred<void>;
  /** Whether the next `stop` returns without stopping, so the test ends the runtime. */
  swallow: boolean;
}

/**
 * Interrupts the fiber issuing a command once, as the notebook publishes an event `event`
 * accepts, or as the backend call `call` begins or returns.
 */
interface Probe {
  at: Phase | null;
  call: string | null;
  event: ((entry: Records.Entry) => boolean) | null;
  fiber: Fiber.Fiber<unknown, unknown> | null;
  /** How many times it interrupted, so a case shows that its step was reached. */
  hits: number;
}

/** A notebook on the mock engine, with the gate, its calls, and what it published. */
const world = Effect.fnUntraced(function* () {
  const host = yield* Host.make({ retention: "50 millis" });
  const mock = MockBackend.make();
  const gate: Gate = {
    name: null,
    entered: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
    exited: yield* Deferred.make<void>(),
    swallow: false,
  };
  const probe: Probe = { at: null, call: null, event: null, fiber: null, hits: 0 };
  const fire = (at: Phase, matched: boolean) => {
    if (probe.at === at && matched && probe.fiber !== null) {
      probe.at = null;
      probe.hits += 1;
      probe.fiber.interruptUnsafe();
    }
  };
  let active = 0;
  let most = 0;
  /** Each call the backend received, with what it names. */
  const calls: Array<string> = [];
  const held = <A, E>(name: string, made: string, effect: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      active += 1;
      most = Math.max(most, active);
      calls.push(made);
      fire("entry", probe.call === name);

      if (gate.name !== name) {
        return effect;
      }
      gate.name = null;
      const { entered, release, exited } = gate;

      return Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(effect),
        Effect.ensuring(Deferred.succeed(exited, undefined)),
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          active -= 1;
          fire("exit", probe.call === name);
        }),
      ),
    );
  const backend: Backend.Make = (context) =>
    Effect.map(mock.backend(context), (engine) => {
      const execute = engine.execute;

      return {
        ...engine,
        start: (runtimeId, decisions) =>
          held("start", `start ${runtimeId}`, engine.start(runtimeId, decisions)),
        stop: (runtimeId) =>
          held(
            "stop",
            `stop ${runtimeId}`,
            Effect.suspend(() => {
              if (!gate.swallow) {
                return engine.stop(runtimeId);
              }
              gate.swallow = false;

              return Effect.void;
            }),
          ),
        runCells: (run) => held("run", `run ${run.runId}`, engine.runCells(run)),
        execute:
          execute === undefined
            ? undefined
            : (run) => held("execute", `execute ${run.runId}`, execute(run)),
        replyInput: (inputId, value) =>
          held("reply", `reply ${inputId} ${value}`, engine.replyInput(inputId, value)),
        cancel: (runId) => held("cancel", `cancel ${runId}`, engine.cancel(runId)),
        interrupt: held("interrupt", "interrupt", engine.interrupt),
        forget: (runId) =>
          Effect.andThen(
            Effect.sync(() => calls.push(`forget ${runId}`)),
            engine.forget(runId),
          ),
      };
    });

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Swept",
    cells: [
      cell("quick", "let x = 1"),
      cell("slow", "sleep 300"),
      cell("ask", "ask name?"),
    ],
    backend,
  });

  const entries: Array<Records.Entry> = [];

  yield* host.follow(n1, (entry) => {
    entries.push(entry);
    fire("decision", probe.event?.(entry) ?? false);
  });

  const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);

  yield* stream.ready;

  const handle = yield* host.notebook(n1);
  const arm = Effect.fnUntraced(function* (name: string) {
    gate.entered = yield* Deferred.make<void>();
    gate.release = yield* Deferred.make<void>();
    gate.exited = yield* Deferred.make<void>();
    gate.name = name;
  });

  return {
    host,
    mock,
    gate,
    arm,
    probe,
    entries,
    stream,
    handle,
    calls,
    most: () => most,
  };
});

type World = Effect.Success<ReturnType<typeof world>>;

/**
 * Fails with `stage`, the last event the notebook published, and the last call its
 * backend received, unless `effect` finishes within five seconds.
 */
const within =
  (w: World, stage: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => {
          const last = w.entries.at(-1);
          return Effect.die(
            new Error(
              `${stage} did not finish within 5 seconds. The last event was ${
                last === undefined ? "none" : describe(last)
              } and the last backend call ${w.calls.at(-1) ?? "none"}.`,
            ),
          );
        },
      }),
    );

const runCell = (w: World, id: string) =>
  w.host.run({ ...call, body: { cells: [{ id: cellId(id) }] } });

/** Starts a runtime and waits until it is ready. */
const started = Effect.fnUntraced(function* (w: World) {
  const { runtime } = yield* w.host.start(call);

  yield* w.handle.awaitRuntime(runtime.id);

  return runtime;
});

/** Runs the slow cell and waits until its execution runs. */
const running = Effect.fnUntraced(function* (w: World) {
  const run = yield* runCell(w, "slow");

  yield* w.stream.until((entry) => describe(entry) === "execution:running");

  return run;
});

/** Runs the ask cell and waits until it asks for an input. */
const asking = Effect.fnUntraced(function* (w: World) {
  const run = yield* runCell(w, "ask");

  yield* w.stream.until((entry) => describe(entry) === "input:pending");

  return run;
});

/** Arranges what `command` needs and answers the effect that issues it. */
const prepare = Effect.fnUntraced(function* (
  w: World,
  command: Command,
): Effect.fn.Return<Effect.Effect<unknown, unknown>, unknown> {
  if (command === "start") {
    return w.host.start(call);
  }

  yield* started(w);

  switch (command) {
    case "stop":
      return w.host.stop(call);
    case "restart":
      return w.host.restart(call);
    case "run":
      return runCell(w, "quick");
    case "execute":
      return w.host.execute({ ...call, body: { code: "let y = 2" } });
    case "interrupt":
      yield* running(w);
      // A run queued behind the slow one, which the interrupt's decision cancels.
      yield* runCell(w, "quick");

      return w.host.interrupt(call);
    case "cancel": {
      // The run waits for an input, which the cancellation's decision cancels.
      const run = yield* asking(w);

      return w.host.cancel({ ...call, body: { runId: run.id } });
    }
    case "dequeue": {
      yield* running(w);

      const queued = yield* runCell(w, "quick");

      return w.host.cancel({ ...call, body: { runId: queued.id } });
    }
    case "reply": {
      yield* asking(w);

      const input = [...w.entries]
        .reverse()
        .find((entry) => describe(entry) === "input:pending");

      if (input === undefined) {
        return yield* Effect.die(new Error("No input was asked for"));
      }

      return w.host.reply({
        ...call,
        body: { inputId: body<Protocol.Input>(input).id, value: "Ada" },
      });
    }
    case "owed start": {
      // The restart's stop returns without stopping, so the test ends the old runtime
      // while the notebook's lock is held: its end queues first, then a command that holds
      // control, which finds the replacement's start owed once the lock is free.
      w.gate.swallow = true;
      yield* w.host.restart(call);

      return w.host.interrupt(call);
    }
  }
});

/**
 * Ends the runtime whose restart's stop returned without stopping, under the notebook's lock,
 * and issues `issued` while the lock is still held, so it holds control as the
 * replacement's start becomes owed.
 */
const owing = Effect.fnUntraced(function* (
  w: World,
  issued: Effect.Effect<void>,
  behind?: (fiber: Fiber.Fiber<void>) => Effect.Effect<void>,
) {
  const runtime = w.entries
    .filter((entry) => entry.event === "runtime")
    .map((entry) => body<Protocol.Runtime>(entry))
    .find((record) => record.state.status === "stopping");
  const instance = w.mock.instances.get(n1);

  if (runtime === undefined || instance === undefined) {
    return yield* Effect.die(new Error("No runtime is stopping"));
  }

  return yield* lockOf(w.handle).withPermits(1)(
    Effect.gen(function* () {
      yield* instance.report(Backend.Event.Stopped({ runtimeId: runtime.id }));
      yield* Effect.sleep(20);

      const fiber = yield* Effect.forkChild(issued);

      yield* Effect.sleep(20);

      if (behind !== undefined) {
        yield* Effect.forkChild(behind(fiber));
        yield* Effect.sleep(20);
      }

      return fiber;
    }),
  );
});

/** Interrupts `issue` at `step`, then lets every hold go. */
const interruptAt = Effect.fnUntraced(function* (
  w: World,
  command: Command,
  issue: Effect.Effect<unknown, unknown>,
  step: Step,
  turns: number,
) {
  // The issuing fiber names itself to the probe before it issues the command.
  const issued = Effect.withFiber((fiber) => {
    w.probe.fiber = fiber;

    return Effect.ignore(issue);
  });

  switch (step) {
    case "control": {
      // Another command holds control in its backend call, so this one waits for it.
      const blocker = command === "start" ? "start" : "interrupt";

      yield* w.arm(blocker);

      const holding = yield* Effect.forkChild(
        Effect.ignore(
          blocker === "start" ? w.host.start(call) : w.host.interrupt(call),
        ),
      );

      yield* Deferred.await(w.gate.entered);

      const fiber = yield* Effect.forkChild(issued);

      yield* Effect.sleep(20);
      yield* Fiber.interrupt(fiber);
      yield* Deferred.succeed(w.gate.release, undefined);
      yield* Fiber.join(holding);

      return;
    }
    case "lock":
      yield* lockOf(w.handle).withPermits(1)(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(issued);

          yield* Effect.sleep(20);
          yield* Fiber.interrupt(fiber);
        }),
      );

      return;
    case "call":
    case "answer": {
      const name = made[command];

      if (name === undefined) {
        return yield* Effect.die(new Error(`${command} makes no backend call`));
      }
      yield* w.arm(name);

      const fiber = yield* Effect.forkChild(issued);

      yield* Deferred.await(w.gate.entered);

      if (step === "call") {
        // The call cannot be interrupted, so the interruption, signalled while the call
        // is held, waits for it.
        fiber.interruptUnsafe();
        yield* Deferred.succeed(w.gate.release, undefined);
        yield* Fiber.await(fiber).pipe(within(w, `${command} interrupted in its call`));

        return;
      }

      // The test takes the notebook's lock during the call, so once the call returns the
      // command waits for the lock to form its answer.
      const taken = yield* Deferred.make<void>();
      const unlock = yield* Deferred.make<void>();
      const holding = yield* Effect.forkChild(
        lockOf(w.handle).withPermits(1)(
          Deferred.succeed(taken, undefined).pipe(
            Effect.andThen(Deferred.await(unlock)),
          ),
        ),
      );

      yield* Deferred.await(taken);
      yield* Deferred.succeed(w.gate.release, undefined);
      yield* Deferred.await(w.gate.exited);
      yield* Fiber.interrupt(fiber);
      yield* Deferred.succeed(unlock, undefined);
      yield* Fiber.join(holding);

      return;
    }
    case "turn": {
      const fiber =
        command === "owed start"
          ? yield* owing(w, issued)
          : yield* Effect.forkChild(issued);

      for (let turn = 0; turn < turns; turn++) {
        yield* Effect.yieldNow;
      }

      yield* Fiber.interrupt(fiber);

      return;
    }
    case "grant": {
      // The command waits for the lock the test holds, and is interrupted as the test
      // hands the lock over.
      const fiber = yield* lockOf(w.handle).withPermits(1)(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(issued);

          yield* Effect.sleep(20);

          if (fiber.pollUnsafe() === undefined) {
            w.probe.hits += 1;
          }

          return fiber;
        }),
      );

      fiber.interruptUnsafe();
      yield* Fiber.await(fiber);

      return;
    }
    case "claim": {
      // A fiber waits for the lock behind the command, so it runs as the command
      // releases the lock it claimed the owed start under, and interrupts it then.
      const fiber = yield* owing(w, issued, (claimer) =>
        lockOf(w.handle).withPermits(1)(
          Effect.sync(() => {
            if (claimer.pollUnsafe() === undefined) {
              w.probe.hits += 1;
              claimer.interruptUnsafe();
            }
          }),
        ),
      );

      yield* Fiber.await(fiber).pipe(within(w, `${command} at its claim`));

      return;
    }
    case "decision":
    case "entry":
    case "exit": {
      // The probe interrupts the command at its step.
      const fiber =
        command === "owed start"
          ? yield* owing(w, issued)
          : yield* Effect.forkChild(issued);

      yield* Fiber.await(fiber).pipe(within(w, `${command} at its ${step}`));
    }
  }
});

/**
 * The notebook still starts and runs a cell after the interruption, every decision the
 * stream showed, during the sweep and the recovery, reached the backend, and the
 * notebook then stops.
 */
const kept = Effect.fnUntraced(function* (w: World) {
  // Work the sweep left in flight settles first: a runtime still starting or stopping
  // finishes, and one left ready has what it was waiting for ended.
  const left = yield* w.handle.runtime;

  if (left !== null && left.state.status === "starting") {
    yield* w.handle
      .awaitRuntime(left.id)
      .pipe(within(w, "the runtime the sweep started"));
  }

  if (left !== null && left.state.status === "stopping") {
    yield* w.handle
      .awaitEnded(left.id)
      .pipe(within(w, "the runtime the sweep stopped"));
  }

  const live = yield* w.handle.runtime;

  if (live !== null && live.state.status === "ready") {
    // Work the sweep left waiting, such as an unanswered input, ends here.
    yield* w.host.interrupt(call).pipe(within(w, "the interrupt after the sweep"));
  } else {
    yield* started(w).pipe(within(w, "a new runtime"));
  }

  const run = yield* runCell(w, "quick");
  const done = yield* w.handle.awaitRun(run.id).pipe(within(w, "the recovery run"));

  expect(done?.state).toMatchObject({ outcome: { kind: "succeeded" } });

  // The host releases a completed run 50 ms after it completes and checks every 50 ms,
  // and tells the backend to forget a released run after it publishes the release.
  yield* Effect.sleep(100);
  const unforgotten = () =>
    w.entries
      .filter((entry) => entry.event === "run.removed")
      .map((entry) => `forget ${String(entry.data["id"])}`)
      .filter((forget) => !w.calls.includes(forget));
  yield* Effect.gen(function* () {
    while (unforgotten().length > 0) {
      yield* Effect.sleep(5);
    }
  }).pipe(within(w, "forgetting every released run"));

  const calls = w.calls;
  const runtimes = w.entries
    .filter((entry) => entry.event === "runtime")
    .map((entry) => body<Protocol.Runtime>(entry));

  for (const id of new Set(runtimes.map((runtime) => runtime.id))) {
    expect(
      calls.filter((made) => made === `start ${id}`),
      `start of ${id}`,
    ).toHaveLength(1);
  }

  for (const runtime of runtimes.filter(
    (record) => record.state.status === "stopping",
  )) {
    expect(calls, `stop of ${runtime.id}`).toContain(`stop ${runtime.id}`);
  }

  for (const entry of w.entries) {
    if (entry.event === "input" && body<Protocol.Input>(entry).status === "answered") {
      const id = body<Protocol.Input>(entry).id;

      expect(
        calls.some((made) => made.startsWith(`reply ${id} `)),
        `reply to ${id}`,
      ).toBe(true);
    }

    if (entry.event === "run.removed") {
      expect(calls, `forget of ${String(entry.data["id"])}`).toContain(
        `forget ${String(entry.data["id"])}`,
      );
    }
  }

  expect(w.most()).toBeLessThanOrEqual(1);

  // Stopping ends the runtime with its runs, which the backend then has no use to forget,
  // so it comes after the checks.
  const stopped = yield* w.host.stop(call);

  yield* w.handle.awaitEnded(stopped.id).pipe(within(w, "the final stop"));
});

interface Case {
  readonly command: Command;
  readonly step: Step;
  readonly turns: number;
  readonly name: string;
}

const steps: ReadonlyArray<readonly [Command, ReadonlyArray<Step>]> = [
  ["start", ["control", "lock", "call", "turn"]],
  ["stop", ["control", "lock", "call", "answer", "turn"]],
  ["restart", ["control", "lock", "call", "turn"]],
  ["interrupt", ["control", "lock", "call", "answer", "turn"]],
  ["cancel", ["control", "lock", "call", "answer", "turn"]],
  ["dequeue", ["control", "lock", "turn"]],
  ["reply", ["control", "lock", "call", "turn"]],
  ["run", ["lock", "turn"]],
  ["execute", ["lock", "turn"]],
  ["owed start", ["turn"]],
];

const cases: ReadonlyArray<Case> = steps.flatMap(([command, each]) =>
  each.flatMap((step): ReadonlyArray<Case> =>
    step === "turn"
      ? Array.from({ length: command === "owed start" ? 65 : 9 }, (_, turns) => ({
          command,
          step,
          turns,
          name: `${command} at turn ${turns}`,
        }))
      : [{ command, step, turns: 0, name: `${command} at ${step}` }],
  ),
);

/** The event each command's decision publishes, which the decision probe waits for. */
const decisions: Record<Command, (entry: Records.Entry) => boolean> = {
  start: (entry) => describe(entry) === "runtime:starting",
  stop: (entry) => describe(entry) === "runtime:stopping",
  restart: (entry) => describe(entry) === "runtime:stopping",
  interrupt: (entry) => describe(entry) === "run:completed:cancelled",
  cancel: (entry) => describe(entry) === "input:cancelled",
  dequeue: (entry) => describe(entry) === "run:completed:cancelled",
  reply: (entry) => describe(entry) === "input:answered",
  run: (entry) => describe(entry) === "run:queued",
  execute: (entry) => describe(entry) === "run:queued",
  // The replacement is published as the old runtime's end is applied, while the
  // command that will send its start waits for the lock.
  "owed start": (entry) => describe(entry) === "runtime:starting",
};

/** The backend call each command makes, which the entry and exit probes watch. */
const probed: Partial<Record<Command, string>> = { ...made, "owed start": "start" };

const phases: ReadonlyArray<Case> = steps.flatMap(([command]) =>
  (["grant", "claim", "decision", "entry", "exit"] as const).flatMap(
    (step): ReadonlyArray<Case> =>
      (step === "grant" && command === "owed start") ||
      (step === "claim" && command !== "owed start") ||
      ((step === "entry" || step === "exit") && probed[command] === undefined)
        ? []
        : [{ command, step, turns: 0, name: `${command} at its ${step}` }],
  ),
);

group("an interrupted command", () => {
  it.live.each([...cases, ...phases])(
    "keeps every decision the stream shows, interrupting $name",
    ({ command, step, turns }) =>
      Effect.gen(function* () {
        const w = yield* world();
        const issue = yield* prepare(w, command);

        if (step === "decision" || step === "entry" || step === "exit") {
          w.probe.at = step;
          w.probe.call = probed[command] ?? null;
          w.probe.event = decisions[command];
        }
        yield* interruptAt(w, command, issue, step, turns);

        if (
          step === "grant" ||
          step === "claim" ||
          step === "decision" ||
          step === "entry" ||
          step === "exit"
        ) {
          expect(w.probe.hits, `the probe at ${command}'s ${step}`).toBe(1);
        }
        yield* kept(w);
      }).pipe(Effect.scoped),
    15_000,
  );
});
