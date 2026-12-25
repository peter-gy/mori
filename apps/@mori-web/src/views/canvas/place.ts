/**
 * Where this browser last looked at each notebook's canvas.
 *
 * A place is kept relative to the card under the middle of the camera, so it holds when
 * other cards took another size or the notebook changed meanwhile. It also names the
 * cell that was selected, since a canvas that opens goes to a cell selected elsewhere
 * and otherwise stays where it was left.
 *
 * @module
 */
import { Option, Schema } from "effect";

/** The card the camera looked at, the point at its centre from that card's corner, and the zoom. */
export const Place = Schema.Struct({
  card: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
  zoom: Schema.Finite,
  selected: Schema.NullOr(Schema.String),
});
export type Place = typeof Place.Type;

const Json = Schema.fromJsonString(Place);
const decode = Schema.decodeUnknownOption(Json);
const encode = Schema.encodeSync(Json);

/** Places by key, for a browser that refuses storage and for a quicker return. */
const places = new Map<string, Place>();

const stored = (key: string) => `mori.canvas-place:${key}`;

/** The place kept under `key`, or null. */
export const recall = (key: string): Place | null => {
  const known = places.get(key);
  if (known !== undefined) {
    return known;
  }
  try {
    return Option.getOrNull(decode(globalThis.localStorage.getItem(stored(key))));
  } catch {
    return null;
  }
};

/** Keeps `place` under `key`. */
export const keep = (key: string, place: Place) => {
  places.set(key, place);
  try {
    globalThis.localStorage.setItem(stored(key), encode(place));
  } catch {
    // The page keeps it for this visit.
  }
};
