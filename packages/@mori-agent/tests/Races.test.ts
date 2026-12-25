/**
 * What an agent's calls do while a person, another call, or the host moves on between
 * two of their steps.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { Deferred, Effect, Fiber, Schema } from "effect";
import {
  Any,
  Edited,
  canvas,
  cells,
  draw,
  everything,
  guide,
  open,
  problem,
  replace,
} from "./lab.ts";

const Undone = Schema.Struct({ undo: Schema.Json });

describe("an undo", () => {
  it.live(
    "of a cell leaves what a person wrote since, also once the agent read it",
    () =>
      Effect.gen(function* () {
        const { call, refused, person, reaches } = yield* open();
        yield* call(Any, "notebook_read", everything);
        const mine = yield* call(
          Edited,
          "notebook_edit",
          cells(replace("tax", "let tax = 3")),
        );
        yield* Effect.promise(() =>
          person.waitFor((state) => state.cells.get("tax")?.code === "let tax = 3"),
        );
        yield* Effect.promise(() =>
          person.client.edit([
            {
              kind: "replace_cell",
              base_etag: person.state.cells.get("tax")?.etag ?? "",
              cell: { id: "tax", code: "let tax = 4", name: "tax", config: {} },
            },
          ]),
        );
        yield* reaches((state) => state.cells.get("tax")?.code === "let tax = 4");
        yield* call(Any, "notebook_read", everything);

        const failure = yield* refused("notebook_edit", { edit: mine.undo });

        expect(failure).toMatchObject({ outcome: "refused", problem: { status: 412 } });
        expect(person.state.cells.get("tax")?.code).toBe("let tax = 4");
      }).pipe(Effect.scoped),
  );

  it.live("of the canvas, a guide or a setting leaves what a person set since", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open();
      yield* call(Any, "notebook_read", {});
      const arranged = yield* call(
        Undone,
        "notebook_edit",
        canvas({ arrangement: "across" }),
      );
      const told = yield* call(Undone, "notebook_edit", {
        edit: { kind: "guide", text: "Mine." },
      });
      const configured = yield* call(Undone, "notebook_edit", {
        edit: { kind: "app_config", set: { width: "full" } },
      });
      yield* Effect.promise(() =>
        person.waitFor((state) => state.document?.app_config.width === "full"),
      );
      yield* draw(person, { ...Canvas.empty, arrangement: "free" });
      yield* guide(person, "Theirs.");
      yield* Effect.promise(() =>
        person.client.configure({
          base_etag: person.state.document?.app_config_etag ?? "*",
          set: { width: "medium" },
        }),
      );
      yield* reaches((state) => state.document?.app_config.width === "medium");
      yield* call(Any, "notebook_read", {});

      for (const { undo } of [arranged, told, configured]) {
        const failure = yield* refused("notebook_edit", { edit: undo });
        expect(failure.outcome).toBe("refused");
      }
      expect(person.state.document?.app_config).toMatchObject({
        width: "medium",
        [Guide.key]: "Theirs.",
      });
    }).pipe(Effect.scoped),
  );

  it.live("of a name leaves the one a person gave since", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open();
      const renamed = yield* call(Undone, "notebook_manage", {
        action: { kind: "rename", name: "Costs" },
      });
      yield* Effect.promise(() => person.client.update({ name: "Budget" }));
      yield* reaches((state) => state.notebook?.name === "Budget");

      yield* refused("notebook_manage", { action: renamed.undo });

      expect(person.state.notebook?.name).toBe("Budget");
    }).pipe(Effect.scoped),
  );
});

describe("an edit while the agent's stream is behind", () => {
  it.live("keeps the code an earlier edit of the agent wrote", () =>
    Effect.gen(function* () {
      const { call, person, stream } = yield* open({ patience: 300 });
      yield* call(Any, "notebook_read", everything);
      stream.hold();
      yield* call(Edited, "notebook_edit", cells(replace("tax", "let tax = 3")));
      const renaming = yield* Effect.forkChild(
        Effect.exit(
          call(
            Edited,
            "notebook_edit",
            cells({ kind: "replace_cell", cell: { id: "tax", name: "vat" } }),
          ),
        ),
      );
      yield* Effect.sleep(100);
      stream.release();
      yield* Fiber.join(renaming);
      yield* Effect.sleep(200);

      expect(person.state.cells.get("tax")?.code).toBe("let tax = 3");
    }).pipe(Effect.scoped),
  );

  it.live("is what the agent's next read shows", () =>
    Effect.gen(function* () {
      const { call, stream } = yield* open({ patience: 300 });
      const Listed = Schema.Struct({
        cells: Schema.Array(Schema.Struct({ id: Schema.String, code: Schema.String })),
      });
      yield* call(Any, "notebook_read", everything);
      stream.hold();
      yield* call(Edited, "notebook_edit", cells(replace("tax", "let tax = 3")));
      const reading = yield* Effect.forkChild(
        call(Listed, "notebook_read", everything),
      );
      yield* Effect.sleep(100);
      stream.release();

      const read = yield* Fiber.join(reading);
      expect(read.cells.find(({ id }) => id === "tax")?.code).toBe("let tax = 3");
    }).pipe(Effect.scoped),
  );

  it.live("deletes no cell that the undo could not give back", () =>
    Effect.gen(function* () {
      const { call, refused, person, stream } = yield* open({ patience: 300 });
      yield* call(Any, "notebook_read", everything);
      stream.hold();
      yield* call(Edited, "notebook_edit", cells(replace("tax", "let tax = 3")));

      const failure = yield* refused(
        "notebook_edit",
        cells({ kind: "delete_cell", id: "tax" }),
      );
      expect(failure.problem.status).toBe(412);
      expect(person.state.cells.has("tax")).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("places both of two cells added at once", () =>
    Effect.gen(function* () {
      const { call, person } = yield* open();
      yield* call(Any, "notebook_read", {});
      const add = (id: string) =>
        call(
          Edited,
          "notebook_edit",
          cells({
            kind: "create_cell",
            cell: { id, code: `show ${id}` },
            after: "price",
          }),
        );
      yield* Effect.all([add("one"), add("two")], { concurrency: "unbounded" });
      yield* Effect.promise(() => person.waitFor((state) => state.cells.size === 5));
      expect(person.state.document?.order.slice(1, 3).toSorted()).toEqual([
        "one",
        "two",
      ]);
    }).pipe(Effect.scoped),
  );
});

/** Drops the answer to the first request of each kind, once the host has done it. */
const losing = () => {
  const lost = new Set<string>();
  return (path: string) => {
    if (lost.has(path)) {
      return undefined;
    }
    lost.add(path);
    return new Promise<void>(() => {});
  };
};

describe("an edit whose answer was lost", () => {
  for (const [what, input] of [
    ["a cell", cells(replace("tax", "let tax = 3"))],
    ["the canvas", canvas({ arrangement: "across" })],
    ["the guide", { edit: { kind: "guide", text: "Mine." } }],
  ] as const) {
    it.live(`of ${what} can be sent again`, () =>
      Effect.gen(function* () {
        const { call, refused, reaches } = yield* open({
          patience: 300,
          answered: losing(),
        });
        yield* call(Any, "notebook_read", {});
        yield* call(Any, "notebook_read", everything);
        const failure = yield* refused("notebook_edit", input);
        expect(failure.outcome).toBe("unknown");
        yield* reaches((state) => (state.document?.version ?? 0) > 1);

        const again = yield* call(
          Schema.Struct({ undo: Schema.Json, next: Schema.String }),
          "notebook_edit",
          input,
        );
        // The first try replaced something. This one did not.
        expect(again.undo).toBeNull();
        expect(again.next).toContain("already held");
      }).pipe(Effect.scoped),
    );
  }
});

for (const beside of ["after", "before"] as const) {
  it.live(`a new cell ${beside} another is there once when it is sent again`, () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open({
        patience: 300,
        answered: losing(),
      });
      yield* call(Any, "notebook_read", {});
      const made = cells({
        kind: "create_cell",
        cell: { id: "made", code: "show hi" },
        [beside]: "tax",
      });
      expect((yield* refused("notebook_edit", made)).outcome).toBe("unknown");
      yield* reaches((state) => state.cells.has("made"));
      // Someone moves it before the agent asks again.
      const order = ["made", "price", "tax", "total"];
      yield* Effect.promise(() =>
        person.client.edit([
          {
            kind: "set_order",
            base_etag: person.state.document?.order_etag ?? "",
            order,
          },
        ]),
      );
      yield* reaches((state) => state.document?.order[0] === "made");

      const again = yield* call(
        Schema.Struct({ undo: Schema.Json }),
        "notebook_edit",
        made,
      );
      expect(again.undo).toBeNull();
      expect(person.state.document?.order).toEqual(order);
      const other = cells({
        kind: "create_cell",
        cell: { id: "made", code: "show ho" },
      });
      expect((yield* refused("notebook_edit", other)).problem.status).toBe(412);
    }).pipe(Effect.scoped),
  );
}

describe("a name given while the agent's own is on its way", () => {
  it.live("is what the undo puts back", () =>
    Effect.gen(function* () {
      let meanwhile: (() => Promise<void>) | undefined;
      const { call, person } = yield* open({
        intercept: async () => {
          await meanwhile?.();
          return undefined;
        },
      });
      yield* call(Any, "notebook_read", {});
      meanwhile = async () => {
        meanwhile = undefined;
        await person.client.update({ name: "Theirs" });
      };
      const renamed = yield* call(
        Schema.Struct({ undo: Any, next: Schema.String }),
        "notebook_manage",
        { action: { kind: "rename", name: "Mine" } },
      );
      expect(renamed.undo).toMatchObject({ name: "Theirs" });
      expect(renamed.next).toContain("undo");
      yield* call(Any, "notebook_manage", { action: renamed.undo });
      yield* Effect.promise(() =>
        person.waitFor((state) => state.notebook?.name === "Theirs"),
      );
    }).pipe(Effect.scoped),
  );
});

describe("a runtime someone else starts", () => {
  it.live("at the same time is the one the call runs in", () =>
    Effect.gen(function* () {
      let meanwhile: (() => Promise<void>) | undefined;
      const { call, person } = yield* open({
        backend: { startDelay: 200 },
        intercept: async (path) => {
          if (path.endsWith("/runtime")) {
            await meanwhile?.();
          }
          return undefined;
        },
      });
      yield* call(Any, "notebook_read", everything);
      meanwhile = async () => {
        meanwhile = undefined;
        await person.client.start();
      };
      const { run } = yield* call(Any, "notebook_run", { cells: ["price"] });
      expect(run).toMatchObject({ status: "completed" });
    }).pipe(Effect.scoped),
  );

  it.live("first makes the host refuse the call's own start", () =>
    Effect.gen(function* () {
      const other = new Map<"start", () => Promise<Response>>();
      const { call, person } = yield* open({
        backend: { startDelay: 200 },
        intercept: (path) =>
          path.endsWith("/runtime") ? other.get("start")?.() : undefined,
      });
      yield* call(Any, "notebook_read", everything);
      other.set("start", async () => {
        await person.client.start();
        return problem(409, "conflict", "The notebook has a runtime.");
      });
      const { run } = yield* call(Any, "notebook_run", { cells: ["price"] });
      expect(run).toMatchObject({ status: "completed" });
    }).pipe(Effect.scoped),
  );

  it.live("after the one that is stopping is waited for", () =>
    Effect.gen(function* () {
      const { call, person, reaches } = yield* open({ backend: { stopDelay: 400 } });
      yield* call(Any, "notebook_read", everything);
      yield* call(Any, "notebook_run", { cells: ["price"] });
      yield* Effect.promise(() => person.client.stop());
      yield* reaches((state) => state.runtime?.state.status === "stopping");
      const { run } = yield* call(Any, "notebook_run", { cells: ["price"] });
      expect(run).toMatchObject({ status: "completed" });
    }).pipe(Effect.scoped),
  );
});

describe("a run whose stream closes under the call", () => {
  it.live("is not said to go on", () =>
    Effect.gen(function* () {
      const { call, person, leave } = yield* open();
      yield* call(Any, "notebook_read", everything);
      yield* call(Edited, "notebook_edit", cells(replace("tax", "sleep 20000")));
      const running = yield* Effect.forkChild(
        call(Any, "notebook_run", { cells: ["tax"] }),
      );
      yield* Effect.promise(() =>
        person.waitFor((state) =>
          state.runs.values().some((run) => run.state.status === "running"),
        ),
      );
      yield* leave;

      const { run, next } = yield* Fiber.join(running);
      expect(run).toMatchObject({ status: "unknown" });
      expect(next).toContain("stream closed before the run ended");
    }).pipe(Effect.scoped),
  );

  it.live("before its runtime is ready is not told that the runtime is gone", () =>
    Effect.gen(function* () {
      const { refused, person, leave } = yield* open({
        backend: { startDelay: 5000 },
      });
      const running = yield* Effect.forkChild(
        refused("notebook_run", { cells: ["price"] }),
      );
      yield* Effect.promise(() =>
        person.waitFor((state) => state.runtime?.state.status === "starting"),
      );
      yield* leave;

      const { problem: why } = yield* Fiber.join(running);
      expect(why.title).toBe("The notebook's stream closed");
    }).pipe(Effect.scoped),
  );
});

describe("a call's budget", () => {
  it.live("covers a change the host never answers", () =>
    Effect.gen(function* () {
      const { call, refused } = yield* open({
        patience: 500,
        intercept: () => new Promise(() => {}),
      });
      yield* call(Any, "notebook_read", everything);
      const began = Date.now();
      const failure = yield* refused(
        "notebook_edit",
        cells(replace("tax", "let tax = 3")),
      );
      expect(failure.outcome).toBe("unknown");
      expect(Date.now() - began).toBeLessThan(4500);
    }).pipe(Effect.scoped),
  );

  it.live("covers a read the host never answers", () =>
    Effect.gen(function* () {
      const { refused } = yield* open({
        patience: 500,
        silent: (path) => path.includes("/outputs/"),
      });
      const failure = yield* refused("notebook_read", {
        view: { kind: "output", output_id: "o1", revision: "1" },
      });
      expect(failure).toMatchObject({
        outcome: "refused",
        problem: { title: "The host did not answer" },
      });
    }).pipe(Effect.scoped),
  );

  it.live("is not spent on a run the host no longer keeps", () =>
    Effect.gen(function* () {
      const { call, person, restart } = yield* open({ patience: 4500 });
      yield* call(Any, "notebook_read", everything);
      yield* call(Edited, "notebook_edit", cells(replace("tax", "sleep 20000")));
      const began = Date.now();
      const running = yield* Effect.forkChild(
        call(Any, "notebook_run", { cells: ["tax"] }),
      );
      yield* Effect.promise(() => person.waitFor((state) => state.runs.size === 1));
      yield* restart();

      const answer = yield* Fiber.join(running);
      expect(answer).toMatchObject({ run: { status: "unknown" } });
      expect(Date.now() - began).toBeLessThan(3500);
    }).pipe(Effect.scoped),
  );

  it.live("is not spent on a runtime that another one replaced", () =>
    Effect.gen(function* () {
      const starting = yield* Deferred.make<void>();
      const { call, person } = yield* open({
        backend: { startDelay: 300 },
        patience: 4000,
        answered: (path) => {
          if (path.endsWith("/runtime")) {
            Effect.runSync(Deferred.succeed(starting, undefined));
          }
          return undefined;
        },
      });
      yield* call(Any, "notebook_read", everything);
      const began = Date.now();
      const running = yield* Effect.forkChild(
        call(Any, "notebook_run", { cells: ["price"] }),
      );
      yield* Deferred.await(starting);
      yield* Effect.promise(() => person.client.restart());
      const { run } = yield* Fiber.join(running);
      expect(run).toMatchObject({ status: "completed" });
      expect(Date.now() - began).toBeLessThan(2500);
    }).pipe(Effect.scoped),
  );
});
