import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { splitter } from "../src/internal/engine.ts";

const mark = "mori-end-1:";

const read = (chunks: Iterable<string>) => {
  const seen: Array<string | number> = [];
  const output = splitter(
    mark,
    (text) => {
      const last = seen.at(-1);

      if (typeof last === "string") {
        seen[seen.length - 1] = last + text;
      } else {
        seen.push(text);
      }
    },
    (id) => {
      seen.push(id);
    },
  );

  for (const chunk of chunks) {
    output.write(chunk);
  }
  output.end();

  return seen;
};

it("tells apart what executions print by the marks behind it", () => {
  expect(read([`a\nb${mark}7\n${mark}8\nc`])).toEqual(["a\nb", 7, 8, "c"]);
});

it("passes on text that only looked like the start of a mark", () => {
  expect(read(["mori-end", "-2:7\nmori"])).toEqual(["mori-end-2:7\nmori"]);
});

it.prop(
  "reads the same whatever the process's writes were split into",
  [
    Schema.Array(Schema.Literals([mark + "12\n", "mori-end-", "mori", "x", "\n", "é"])),
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }))),
  ],
  ([parts, cuts]) => {
    const whole = parts.join("");
    const chunks: Array<string> = [];
    let at = 0;

    for (const cut of cuts) {
      chunks.push(whole.slice(at, at + cut));
      at += cut;
    }
    chunks.push(whole.slice(at));
    expect(read(chunks)).toEqual(read([whole]));
  },
);
