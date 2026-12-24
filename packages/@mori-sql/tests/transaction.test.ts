import { describe, expect, it } from "vite-plus/test";
import * as Transaction from "../src/internal/transaction.ts";

const settled = (settled: Partial<Transaction.Settled>): Transaction.Settled => ({
  control: null,
  outcome: "succeeded",
  state: "open",
  wrote: [],
  ...settled,
});

/** A transaction in which one cell ended and another wrote since. */
const open = () => {
  const begun = Transaction.settle<string, string>(
    [],
    settled({ control: { kind: "begin" }, wrote: ["first"] }),
    "before",
  );
  const { transaction } = Transaction.publish(
    Transaction.succeed(begun.transaction, "cell"),
  );
  return Transaction.settle(transaction, settled({ wrote: ["second"] }), "inside")
    .transaction;
};
const commit = { control: { kind: "commit" }, state: "none" } as const;

describe("the end of a transaction", () => {
  it("publishes what nobody heard of once it commits", () => {
    expect(Transaction.settle(open(), settled(commit), "inside")).toEqual({
      transaction: [],
      undone: null,
      written: ["second"],
    });
  });

  it("takes back its cells and what others read once it rolls back", () => {
    expect(
      Transaction.settle(open(), settled({ ...commit, outcome: "failed" }), "inside"),
    ).toEqual({
      transaction: [],
      undone: {
        views: ["before"],
        cells: ["cell"],
        published: ["first"],
        certain: true,
      },
      written: [],
    });
  });

  it("does both when its COMMIT was interrupted, which may have finished", () => {
    expect(
      Transaction.settle(open(), settled({ ...commit, outcome: "unknown" }), "inside"),
    ).toEqual({
      transaction: [],
      undone: {
        views: ["before", "inside"],
        cells: ["cell"],
        published: ["first"],
        certain: false,
      },
      written: ["second"],
    });
  });

  it("loses its changes as soon as an error aborts it", () => {
    const step = Transaction.settle(
      open(),
      settled({ outcome: "failed", state: "aborted" }),
      "inside",
    );
    expect(step.undone).toEqual({
      views: ["before"],
      cells: ["cell"],
      published: ["first"],
      certain: true,
    });
    // The rollback that follows has nothing left to take back but the views.
    expect(
      Transaction.settle(step.transaction, settled({ state: "none" }), "before").undone,
    ).toEqual({ views: ["before"], cells: [], published: [], certain: true });
  });
});
