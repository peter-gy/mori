import { assert, describe, it } from "@effect/vitest";
import type * as Snapshot from "@mori/view/Snapshot";
import * as CellOrder from "../src/views/notebook/CellOrder.ts";
import { forecast } from "./notebooks.ts";

const live = forecast(["current", "current", "current"]);
const host = { order: ["growth", "forecast", "summary"], base: "order-1", version: 1 };

function permutations(ids: ReadonlyArray<string>): Array<Array<string>> {
  if (ids.length === 0) {
    return [[]];
  }
  return ids.flatMap((id) =>
    permutations(ids.filter((other) => other !== id)).map((tail) => [id, ...tail]),
  );
}

const lifted = (cell: string, pending: CellOrder.Pending | null = null) => {
  const lift = CellOrder.lift(CellOrder.host(live), pending, cell, "keyboard");
  assert.isDefined(lift);
  return lift;
};

describe("moved", () => {
  it("lands the cell at the index and keeps every other cell in order", () => {
    for (const order of permutations(["a", "b", "c", "d", "__proto__"])) {
      for (const cell of order) {
        for (let to = 0; to < order.length; to++) {
          const result = CellOrder.moved(order, cell, to);

          assert.strictEqual(result.indexOf(cell), to);
          assert.deepStrictEqual(
            result.filter((id) => id !== cell),
            order.filter((id) => id !== cell),
          );
        }
      }
    }
  });
});

describe("lift", () => {
  it("lifts from the order on screen and the etag it was read at", () => {
    assert.deepStrictEqual(lifted("forecast"), {
      cell: "forecast",
      from: 1,
      to: 1,
      order: ["growth", "forecast", "summary"],
      base: "order-1",
      via: "keyboard",
    });
  });

  it("refuses a notebook the user may not edit or that is still arriving", () => {
    const readOnly: Snapshot.Snapshot = { ...live, operations: ["runtime.run"] };
    const arriving: Snapshot.Snapshot = {
      ...live,
      document: live.document && {
        ...live.document,
        order: [...live.document.order, "late"],
      },
    };
    const connecting: Snapshot.Snapshot = { ...live, phase: "snapshot" };

    for (const snapshot of [readOnly, arriving, connecting]) {
      assert.isUndefined(
        CellOrder.lift(CellOrder.host(snapshot), null, "growth", "pointer"),
      );
    }
  });
});

describe("keyboard steps", () => {
  it("moves the slot with the arrows, Home and End, and stops at either end", () => {
    const lift = lifted("forecast");
    const keys = ["ArrowUp", "ArrowUp", "ArrowDown", "End", "ArrowDown", "Home", "Tab"];
    const slots: Array<number> = [];
    for (const key of keys) {
      slots.push(CellOrder.step({ ...lift, to: slots.at(-1) ?? 1 }, key).to);
    }

    assert.deepStrictEqual(slots, [0, 0, 1, 2, 2, 0, 0]);
  });
});

describe("drop", () => {
  it("sends one set_order against the etag the lift was read at", () => {
    const result = CellOrder.drop(lifted("growth"), null, host, 2);

    assert.deepStrictEqual(result, {
      _tag: "Sent",
      pending: {
        cell: "growth",
        order: ["forecast", "summary", "growth"],
        accepted: null,
        queue: [],
      },
      change: {
        kind: "set_order",
        order: ["forecast", "summary", "growth"],
        base_etag: "order-1",
      },
    });
  });

  it("sends nothing when the cell lands where it started", () => {
    assert.deepStrictEqual(CellOrder.drop(lifted("growth"), null, host, 0), {
      _tag: "Unmoved",
    });
  });

  it("queues a move made while another waits, and shows both", () => {
    const first = CellOrder.drop(lifted("growth"), null, host, 2);
    assert.strictEqual(first._tag, "Sent");
    if (first._tag !== "Sent") {
      return;
    }
    const second = CellOrder.drop(
      lifted("summary", first.pending),
      first.pending,
      host,
      0,
    );

    assert.deepStrictEqual(second, {
      _tag: "Queued",
      pending: {
        cell: "summary",
        order: ["summary", "forecast", "growth"],
        accepted: null,
        queue: [{ cell: "summary", after: null }],
      },
    });
  });
});

describe("settle", () => {
  const pending: CellOrder.Pending = {
    cell: "growth",
    order: ["forecast", "summary", "growth"],
    accepted: 2,
    queue: [],
  };

  it("keeps the order on screen until the host reports a new order", () => {
    assert.strictEqual(CellOrder.settle(pending, host), pending);
    const sending = { ...pending, accepted: null };
    assert.strictEqual(
      CellOrder.settle(sending, { ...host, base: "order-2", version: 2 }),
      sending,
    );
  });

  it("finishes once the host's order moves on", () => {
    assert.isNull(
      CellOrder.settle(pending, { order: pending.order, base: "order-2", version: 2 }),
    );
  });

  it("finishes when a peer moved the cell back before the page drew the move", () => {
    // An order's etag names the order, so the host's is the one the move started from.
    assert.isNull(CellOrder.settle(pending, { ...host, version: 3 }));
    const queued = { ...pending, queue: [{ cell: "summary", after: null }] };
    assert.deepStrictEqual(CellOrder.settle(queued, { ...host, version: 3 }), {
      pending: {
        ...pending,
        order: ["summary", "growth", "forecast"],
        accepted: null,
      },
      change: {
        kind: "set_order",
        order: ["summary", "growth", "forecast"],
        base_etag: "order-1",
      },
    });
  });

  it("replays queued moves on the host's order, keeping a peer's move", () => {
    // A peer moved summary to the top while our move of growth was in flight.
    const peer = {
      order: ["summary", "forecast", "growth"],
      base: "order-3",
      version: 3,
    };
    const next = CellOrder.settle(
      { ...pending, queue: [{ cell: "growth", after: "summary" }] },
      peer,
    );

    assert.deepStrictEqual(next, {
      pending: {
        ...pending,
        order: ["summary", "growth", "forecast"],
        accepted: null,
        queue: [],
      },
      change: {
        kind: "set_order",
        order: ["summary", "growth", "forecast"],
        base_etag: "order-3",
      },
    });
  });
});

describe("shown", () => {
  it("shows a pending order, with cells it doesn't name after it", () => {
    const pending: CellOrder.Pending = {
      cell: "summary",
      order: ["summary", "growth"],
      accepted: null,
      queue: [],
    };

    assert.deepStrictEqual(
      CellOrder.shown(live, null, pending).map((cell) => cell.id),
      ["summary", "growth", "forecast"],
    );
  });

  it("retries a refused move on the host's current order", () => {
    assert.deepStrictEqual(CellOrder.retry(host, "summary", null), {
      kind: "set_order",
      order: ["summary", "growth", "forecast"],
      base_etag: "order-1",
    });
    assert.isUndefined(CellOrder.retry(host, "forecast", "growth"));
  });
});
