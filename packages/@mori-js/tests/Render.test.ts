/** What a cell shows of the values it produces. */
import { Schema } from "effect";
import { expect, it } from "vite-plus/test";
import * as Render from "../src/internal/render.ts";

const Json = Schema.fromJsonString(Schema.Json);

const shown = (value: unknown) => {
  const { output } = Render.display(value);

  return output === null ? null : Schema.decodeUnknownSync(Json)(output.data);
};

it("says how much of a long list or object it leaves out", () => {
  const numbers = Array.from({ length: 1500 }, (_, index) => index);
  const fields = Object.fromEntries(numbers.map((index) => [`f${index}`, index]));

  expect(shown(numbers)).toEqual([...numbers.slice(0, 200), "… 1,300 more"]);
  expect(Object.entries(shown(fields) ?? {}).at(-1)).toEqual(["…", "… 1,300 more"]);
  expect(shown(numbers.slice(0, 200))).toEqual(numbers.slice(0, 200));
});
