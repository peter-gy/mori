import { objects } from "@marimo-team/host-protocol/Objects";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { events, eventNames, extensions, kindOf } from "../src/Contract.ts";

const Item = Schema.Struct({ id: Schema.String });

describe("the events of an object definition", () => {
  it("names one event for each operation it declares", () => {
    expect(eventNames({ kind: "note", put: Item, streams: ["notebook"] })).toEqual([
      "note",
    ]);
    expect(
      eventNames({
        kind: "note",
        put: Item,
        patch: Item,
        post: Item,
        delete: true,
        streams: ["notebook"],
      }),
    ).toEqual(["note", "note.patched", "note.posted", "note.removed"]);
  });

  it("reads the kind back from each event's name", () => {
    for (const name of [
      "mori.binding",
      "mori.binding.patched",
      "mori.binding.posted",
      "mori.binding.removed",
    ]) {
      expect(kindOf(name)).toBe("mori.binding");
    }
    expect(kindOf("ready")).toBe("ready");
  });

  it("matches the names marimo derives for the served streams", () => {
    const declared = [...objects, ...extensions.flatMap((e) => [...e.objects])];
    const derived = new Set<string>(
      events.Event.members.map((member) => member.fields.event.literal),
    );
    for (const name of declared.flatMap((object) => [...eventNames(object)])) {
      expect(derived).toContain(name);
    }
  });
});
