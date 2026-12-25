/**
 * Runs the highlighter beside the page, so no draw or keystroke waits for it.
 *
 * Shiki translates a grammar's patterns and the browser compiles them with the first
 * code that needs them, which takes a phone several long tasks. `coloring.ts` starts
 * this worker and asks it. A line is sent once and named by its number afterwards, so an
 * answer to a keystroke holds the line it changed and the numbers of the others, and the
 * page keeps the same objects for lines that did not change.
 *
 * @module
 */
import { load, tokenize } from "./highlighter.ts";
import type { Token } from "./highlighter.ts";
import type { Language } from "./Code.ts";

/** Code to color. */
export interface Question {
  readonly id: number;
  readonly code: string;
  readonly language: Language;
}

/** The colored lines, or null when the language did not load. */
export interface Answer {
  readonly id: number;
  /** The number of each line, or null for a failure. */
  readonly lines: ReadonlyArray<number> | null;
  /** The lines this answer names for the first time. */
  readonly fresh: ReadonlyArray<readonly [number, ReadonlyArray<Token>]>;
  /** Whether numbers start over, so the page forgets the lines it has. */
  readonly over: boolean;
}

/** How many lines have a number before they start over. */
const most = 50_000;

let numbers = new WeakMap<ReadonlyArray<Token>, number>();
let count = 0;

addEventListener("message", ({ data }: MessageEvent<Question>) => {
  void load(data.language).then(
    () => {
      const over = count > most;
      if (over) {
        numbers = new WeakMap();
        count = 0;
      }
      const fresh: Array<readonly [number, ReadonlyArray<Token>]> = [];
      const lines = tokenize(data.code, data.language).map((line) => {
        const known = numbers.get(line);
        if (known !== undefined) {
          return known;
        }
        numbers.set(line, ++count);
        fresh.push([count, line]);
        return count;
      });
      postMessage({ id: data.id, lines, fresh, over } satisfies Answer);
    },
    () => {
      postMessage({
        id: data.id,
        lines: null,
        fresh: [],
        over: false,
      } satisfies Answer);
    },
  );
});
