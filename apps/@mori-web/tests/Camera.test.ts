/** Where the canvas's camera looks, and which cards it gives their output. */
import { describe, expect, it } from "@effect/vitest";
import * as Camera from "../src/views/canvas/camera.ts";
import * as Near from "../src/views/canvas/near.ts";

const phone: Camera.Screen = {
  width: 390,
  height: 700,
  room: { x: 12, y: 12, width: 366, height: 614 },
};
const desktop: Camera.Screen = {
  width: 1440,
  height: 800,
  room: { x: 12, y: 60, width: 1416, height: 680 },
};
/** Where `box` is on the screen of `camera`. */
const shown = (box: Camera.Box, camera: Camera.Camera): Camera.Box => ({
  x: box.x * camera.zoom + camera.x,
  y: box.y * camera.zoom + camera.y,
  width: box.width * camera.zoom,
  height: box.height * camera.zoom,
});
const expectInside = (box: Camera.Box, room: Camera.Box) => {
  expect(box.x).toBeGreaterThanOrEqual(room.x - 0.01);
  expect(box.y).toBeGreaterThanOrEqual(room.y - 0.01);
  expect(box.x + box.width).toBeLessThanOrEqual(room.x + room.width + 0.01);
  expect(box.y + box.height).toBeLessThanOrEqual(room.y + room.height + 0.01);
};
const everything = { x: 0, y: 0, width: 3200, height: 2600 };
const table = { x: 900, y: 40, width: 600, height: 392 };

describe("the camera", () => {
  it("opens a phone on the first card at the width of the screen", () => {
    const camera = Camera.opening(everything, table, phone);
    const card = shown(table, camera);

    expectInside(card, phone.room);
    expect(card.width).toBeCloseTo(phone.room.width);
  });

  it("starts on the first card with something to show, and stays there", () => {
    const cards = [
      { id: "intro", empty: true },
      { id: "menu", empty: false },
      { id: "sales", empty: false },
    ];
    const ran = cards.map((card) => ({ ...card, empty: false }));
    const none = cards.map((card) => ({ ...card, empty: true }));

    expect(Camera.openingOn(cards, null, null)?.id).toBe("menu");
    expect(Camera.openingOn(cards, "intro", null)?.id).toBe("intro");
    expect(Camera.openingOn(none, null, null)?.id).toBe("intro");
    // An earlier cell that runs later leaves the reader where the canvas opened.
    expect(Camera.openingOn(ran, null, "menu")?.id).toBe("menu");
    // A canvas that opened on nothing goes to the first output.
    expect(Camera.openingOn(cards, null, "intro")?.id).toBe("menu");
  });

  it("opens on every card when their text can be read", () => {
    expect(Camera.opening(everything, table, desktop)).toEqual(
      Camera.fitting(everything, desktop),
    );
    expectInside(
      shown(everything, Camera.opening(everything, table, desktop)),
      desktop.room,
    );
  });

  it("reads a card taller than the screen from its top", () => {
    const tall = { ...table, height: 4000 };
    const card = shown(tall, Camera.reading(tall, phone));

    expect(card.y).toBeCloseTo(phone.room.y);
    expect(card.width).toBeCloseTo(phone.room.width);
  });

  it("zooms out as far as every card needs, however many there are", () => {
    const huge = { x: 0, y: 0, width: 8000, height: 24_000 };

    expect(Camera.least(everything, phone)).toBe(0.1);
    expect(Camera.least(huge, phone)).toBe(Camera.fitting(huge, phone).zoom);
    expectInside(shown(huge, Camera.fitting(huge, phone)), phone.room);
  });

  it("tells the card it shows from another one of the same width", () => {
    const beside = { ...table, x: table.x + 700 };
    const camera = Camera.reading(table, phone);

    expect(Camera.isNear(camera, { ...camera, x: camera.x + 10 })).toBe(true);
    expect(Camera.isNear(camera, Camera.reading(beside, phone))).toBe(false);
  });

  it("keeps the point between two fingers under them", () => {
    const before = { x: 40, y: -30, zoom: 0.5 };
    const at = { x: 200, y: 300 };
    const anchor = Camera.toCanvas(before, at);
    const after = Camera.holding(anchor, { x: 230, y: 280 }, 1.25);

    expect(Camera.toCanvas(after, { x: 230, y: 280 })).toEqual(anchor);
  });
});

describe("the cards that hold an output", () => {
  /** Fifty cards in a column, of which a view shows about two. */
  const places = new Map(
    Array.from({ length: 50 }, (_, at): [string, Camera.Box] => [
      `c${at}`,
      { x: 0, y: at * 500, width: 600, height: 400 },
    ]),
  );
  const view = { x: 0, y: 5000, width: 600, height: 900 };

  it("fills the screen from its middle, then what lies half a screen around", () => {
    const next = Near.wanted({ places, view, near: new Set(), selected: null });

    expect(new Set(next.slice(0, 2))).toEqual(new Set(["c10", "c11"]));
    expect(new Set(next)).toEqual(new Set(["c9", "c10", "c11", "c12"]));
    expect(Near.wanted({ places, view, near: new Set(next), selected: null })).toEqual(
      [],
    );
  });

  it("leaves the outputs of a long canvas out until the camera comes near", () => {
    const near = new Set<string>();
    for (let round = 0; round < 50; round++) {
      for (const id of Near.wanted({ places, view, near, selected: null })) {
        near.add(id);
      }
    }

    expect(near.size).toBe(4);
  });

  it("takes outputs back from the farthest cards, but not from the selected one", () => {
    const near = new Set(places.keys());
    const gone = Near.dropped({ places, view, near, selected: "c49" });

    expect(gone).toEqual(["c48", "c47"]);
  });
});
