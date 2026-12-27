/**
 * What typing does when several answers are lost, which the model of it leaves out, and
 * after a try that the host stopped.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Typing from "../src/views/notebook/Typing.ts";

const begun = Typing.begun<{ readonly cell: string }, null>({
  code: "a",
  from: "a",
  base: "a1",
  version: 1,
  conflict: false,
  settings: null,
});
const shown = (code: string, version: number) => ({
  code,
  etag: code + version,
  version,
  settings: null,
  document: `d${version}`,
});

describe("typing whose answers are lost", () => {
  it("knows each of its texts again when the page shows it", () => {
    let lane = begun;

    for (const [key, code] of [
      ["k1", "ab"],
      ["k2", "abc"],
      ["k3", "abcd"],
    ] as const) {
      lane = Typing.sent(Typing.typed(lane, code), key, 0);
    }
    for (const key of ["k3", "k1", "k2"]) {
      lane = Typing.lost(lane, key, 0);
    }
    lane = Typing.seen(lane, shown("ab", 2), 0);
    expect(lane.text).toMatchObject({ code: "abcd", from: "ab", conflict: false });
    // What the page did not know it had written is saved like everything else.
    expect(Typing.due(lane, 0, true)).toBe("d2");
    expect(Typing.next(lane, 1000)).toEqual({ _tag: "Try" });
  });

  it("saves now and then while typing goes on", () => {
    let lane = Typing.sent(Typing.typed(begun, "ab"), "k1", 0);

    lane = Typing.accepted(
      lane,
      "k1",
      { etag: "ab2", version: 2 },
      { document: "d2", changed: true },
      0,
    );
    expect(Typing.due(lane, 1000, false)).toBeNull();
    expect(Typing.due(lane, 3000, false)).toBe("d2");
    expect(Typing.due(Typing.saves(lane, "d2"), 3000, false)).toBeNull();
  });
});

describe("typing whose try was stopped", () => {
  const out = Typing.sent(Typing.typed(begun, "ab"), "k1", 0);
  const mistake = { cell: "one" };

  it.each(["newer-try", "other-work"] as const)(
    "goes out again a moment after a stop by %s",
    (by) => {
      const lane = Typing.stopped(out, "k1", by, mistake, 1000);

      expect(lane.refusal).toBeNull();
      expect(Typing.next(lane, 1000)).toEqual({ _tag: "Wait", for: 300 });
      expect(Typing.next(lane, 1300)).toEqual({ _tag: "Try" });
    },
  );

  it("rests after an interrupt until the text changes, whatever the document does", () => {
    const lane = Typing.stopped(out, "k1", "interrupt", mistake, 1000);

    expect(lane.refusal?.error).toBe(mistake);
    expect(Typing.next(Typing.moved(lane, 9), 60_000)).toEqual({ _tag: "Rest" });
    expect(Typing.next(Typing.typed(lane, "abc"), 60_000)).toEqual({ _tag: "Try" });
  });
});
