/**
 * The runtime's lifecycle through random commands and backend reports, taken as the
 * notebook takes them. After every step the stream shows the runtime the state holds,
 * every runtime moved forward only, each runtime's resources are held or were released
 * once, and whoever waits for a runtime is told once and for all.
 */
import { expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";
import * as Lifecycle from "../src/internal/lifecycle.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Protocol from "../src/Protocol.ts";

type State = Lifecycle.State<string, string>;
type Status = Protocol.RuntimeState["status"];

const at = Schemas.Timestamp.make("2026-01-01T00:00:00.000Z");

const Command = Schema.Literals([
  "start",
  "start",
  "prepared",
  "prepared",
  "abandon",
  "claim",
  "progress",
  "ready",
  "ready",
  "ready",
  "stop",
  "restart",
  "restart",
  "reset",
  "end",
  "end",
  "reserve deletion",
  "release deletion",
  "close",
]);

/** The statuses a runtime may show after each one. */
const later = {
  starting: ["starting", "ready", "stopping", "ended"],
  ready: ["ready", "stopping", "ended"],
  stopping: ["ended"],
  ended: [],
} satisfies Record<Status, ReadonlyArray<Status>>;

/** Takes `commands` through the transitions and checks the invariants after each. */
const drive = (commands: ReadonlyArray<typeof Command.Type>) => {
  let state: State = Lifecycle.none;
  let made = 0;
  const shown = new Map<string, string>();
  const statuses = new Map<string, Status>();
  const reserved: Array<string> = [];
  const released: Array<string> = [];
  const settled = new Set<string>();
  const ended = new Set<string>();

  const reserve = (): Lifecycle.Reserved<string> => {
    const id = Schemas.RuntimeId.make(`rt${(made += 1)}`);
    reserved.push(id);

    return {
      runtime: {
        id,
        notebook_id: Schemas.NotebookId.make("n1"),
        marimo_version: null,
        created_at: at,
        state: { status: "starting", message: null },
      },
      resources: id,
    };
  };

  const take = (step: Lifecycle.Step<State, string>) => {
    state = step.state;
    released.push(...step.released);

    for (const change of step.published) {
      if (change._tag === "Removed") {
        expect(shown.delete(change.id)).toBe(true);
        continue;
      }
      const { id } = change.runtime;
      const { status } = change.runtime.state;
      const before = statuses.get(id);

      expect(before === undefined ? ["starting"] : later[before]).toContain(status);
      statuses.set(id, status);
      shown.set(id, status);
      // Between any two events the stream shows at most one runtime.
      expect(shown.size).toBe(1);
    }
  };

  const step = (command: typeof Command.Type) => {
    const live = Lifecycle.live(state);

    switch (command) {
      case "start":
        if (state._tag === "None" || state._tag === "Ended") {
          state = Lifecycle.prepare(state, `p${(made += 1)}`);
        }
        break;
      case "prepared":
        if (state._tag === "Preparing") {
          const decisions = { kernel: state.preparation };
          take(Lifecycle.adopt(state, reserve(), decisions, "start"));
        }
        break;
      case "abandon":
        state = Lifecycle.abandon(state);
        expect(Lifecycle.preparation(state)).toBeNull();
        break;
      case "claim":
        if (state._tag === "Starting" && state.owed) {
          state = Lifecycle.claim(state);
        }
        break;
      case "progress":
        if (state._tag === "Starting") {
          take(Lifecycle.progress(state, "Installing"));
        }
        break;
      case "ready":
        if (state._tag === "Starting" || state._tag === "Ready") {
          take(Lifecycle.ready(state, "1.0", []));
        }
        break;
      case "stop":
        if (live !== null) {
          take(Lifecycle.stop(live, "stop"));
        }
        break;
      case "restart":
        if (state._tag === "Ready") {
          take(Lifecycle.restart(state, reserve(), "restart"));
        }
        break;
      case "reset":
        if (state._tag === "Ready") {
          const { decisions } = state;
          take(Lifecycle.reset(state, "lost", at, reserve()));
          expect(state).toMatchObject({ _tag: "Starting", owed: true, decisions });
        }
        break;
      case "end":
        if (live !== null) {
          take(Lifecycle.end(live, { kind: "stopped" }, at));

          if (live._tag === "Replacing") {
            expect(state).toMatchObject({
              _tag: "Starting",
              owed: true,
              request: "restart",
              decisions: live.decisions,
              runtime: { id: live.next.runtime.id },
            });
          }
        }
        break;
      case "reserve deletion":
        if (
          state._tag === "None" ||
          state._tag === "Ended" ||
          state._tag === "Preparing"
        ) {
          state = { _tag: "Deleting", from: state };
        }
        break;
      case "release deletion":
        if (state._tag === "Deleting") {
          state = state.from;
        }
        break;
      case "close":
        if (state._tag !== "Closed") {
          take(Lifecycle.close(state, "delete"));
          expect(shown.size).toBe(0);
        }
        break;
    }
  };

  for (const command of commands) {
    step(command);

    const current = Lifecycle.runtime(state);
    const live = Lifecycle.live(state);
    const held =
      live === null
        ? []
        : live._tag === "Replacing"
          ? [live.resources, live.next.resources]
          : [live.resources];

    expect([...shown]).toEqual(
      current === null ? [] : [[current.id, current.state.status]],
    );
    expect(live?.runtime.id ?? null).toBe(
      current === null || current.state.status === "ended" ? null : current.id,
    );
    expect(held.length + released.length).toBe(reserved.length);
    expect(new Set([...held, ...released])).toEqual(new Set(reserved));

    for (const id of reserved) {
      // What a waiter waits for stays so, and none waits without a live runtime.
      expect(Lifecycle.settled(state, id) || !settled.has(id)).toBe(true);
      expect(Lifecycle.ended(state, id) || !ended.has(id)).toBe(true);
      expect(Lifecycle.settled(state, id) || live !== null).toBe(true);

      if (Lifecycle.settled(state, id)) {
        settled.add(id);
      }

      if (statuses.has(id) && Lifecycle.ended(state, id)) {
        ended.add(id);
      }
    }
  }

  return true;
};

it.prop(
  "keeps one runtime, its resources, and its waiters consistent",
  { commands: Arbitrary.array(Arbitrary.schema(Command), { maxLength: 40 }) },
  ({ commands }) => drive(commands),
  { arbitrary: { runs: 1000, seed: 11 } },
);
