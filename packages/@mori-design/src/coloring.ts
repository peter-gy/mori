/**
 * Asks for the colors of code, and keeps the ones there are while code changes.
 *
 * {@link color} runs the highlighter in a worker of the page, or in place where there is
 * no worker, as on a server. {@link carry} draws an edit at once with the colors around
 * it, until the answer for the new code arrives.
 *
 * @module
 */
import { Equal } from "effect";
import type { Language } from "./Code.ts";
import type { Lines, Token } from "./highlighter.ts";
import type { Answer, Question } from "./highlighter.worker.ts";

/** Colored code. */
export interface Colored {
  readonly code: string;
  readonly lines: Lines;
}

type Line = Lines[number];
type Ask = (code: string, language: Language) => Promise<Lines>;

/** Runs the highlighter in the page's own thread. */
const inPlace: Ask = async (code, language) => {
  const { load, tokenize } = await import("./highlighter.ts");
  await load(language);
  return tokenize(code, language);
};

/** Starts the worker. A worker that does not run hands every question to {@link inPlace}. */
const beside = (): Ask => {
  const worker = new Worker(new URL("./highlighter.worker.ts", import.meta.url), {
    type: "module",
    name: "mori-highlighter",
  });
  const waiting = new Map<number, PromiseWithResolvers<Lines>>();
  const known = new Map<number, Line>();
  let asked = 0;
  let isBroken = false;

  worker.addEventListener("message", ({ data }: MessageEvent<Answer>) => {
    const question = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.over) {
      known.clear();
    }
    for (const [number, line] of data.fresh) {
      known.set(number, line);
    }
    if (data.lines === null) {
      question?.reject(new Error("The language did not load."));
    } else {
      question?.resolve(data.lines.map((number) => known.get(number) ?? []));
    }
  });
  worker.addEventListener("error", () => {
    isBroken = true;
    for (const { reject } of waiting.values()) {
      reject(new Error("The highlighter stopped."));
    }
    waiting.clear();
  });

  return (code, language) => {
    if (isBroken) {
      return inPlace(code, language);
    }
    const answer = Promise.withResolvers<Lines>();
    const id = ++asked;
    waiting.set(id, answer);
    worker.postMessage({ id, code, language } satisfies Question);
    return answer.promise.catch((error: unknown) => {
      if (isBroken) {
        return inPlace(code, language);
      }
      throw error;
    });
  };
};

let ask: Ask | undefined;

const cache = new Map<string, Colored>();
const cacheSize = 400;
const keyOf = (code: string, language: Language) => `${language}\u0000${code}`;

/** The colors of `code` when they are known already, so it needs no plain frame first. */
export const peek = (code: string, language: Language): Colored | undefined =>
  cache.get(keyOf(code, language));

/** Colors `code`, or rejects when its language does not load. */
export async function color(code: string, language: Language): Promise<Colored> {
  const known = peek(code, language);
  if (known !== undefined) {
    return known;
  }
  ask ??= "Worker" in globalThis && "document" in globalThis ? beside() : inPlace;
  // A model holds this, and comparing every line of it would cost more than drawing it.
  const colored = Equal.byReferenceUnsafe({ code, lines: await ask(code, language) });
  if (cache.size >= cacheSize) {
    cache.delete(cache.keys().next().value ?? "");
  }
  cache.set(keyOf(code, language), colored);
  return colored;
}

/** Code as lines without colors. */
export const plain = (code: string): Lines =>
  code.split("\n").map((content) => [{ content, kind: undefined }]);

/** The first `length` characters of a line's tokens. */
function start(line: Line, length: number): Array<Token> {
  const kept: Array<Token> = [];
  let left = length;
  for (const token of line) {
    if (left <= 0) {
      break;
    }
    kept.push(
      token.content.length <= left
        ? token
        : { ...token, content: token.content.slice(0, left) },
    );
    left -= token.content.length;
  }
  return kept;
}

/** A line's tokens from character `from` on. */
function rest(line: Line, from: number): Array<Token> {
  let at = 0;
  return line.flatMap((token) => {
    const cut = Math.max(0, from - at);
    at += token.content.length;
    return cut >= token.content.length
      ? []
      : [cut === 0 ? token : { ...token, content: token.content.slice(cut) }];
  });
}

/**
 * The lines of `code`, in the colors that the code before the edit had.
 *
 * What stands before and after the edit keeps its colors, and what was typed takes the
 * color it was typed into. Lines the edit did not reach stay the same objects.
 */
export function carry({ code: before, lines }: Colored, code: string): Lines {
  if (before === code) {
    return lines;
  }
  const old = before.split("\n");
  const now = code.split("\n");
  if (lines.length !== old.length) {
    return plain(code);
  }
  const shorter = Math.min(old.length, now.length);
  let top = 0;
  while (top < shorter && old[top] === now[top]) {
    top++;
  }
  let bottom = 0;
  while (
    bottom < shorter - top &&
    old[old.length - 1 - bottom] === now[now.length - 1 - bottom]
  ) {
    bottom++;
  }

  // The edit lies between the first line that differs and the last.
  const first = old[top] ?? "";
  const last = old[old.length - 1 - bottom] ?? "";
  const lastAt = now.length - 1 - bottom;
  const edited = now.slice(top, now.length - bottom).map((text, index) => {
    let head = 0;
    if (index === 0 && top < old.length - bottom) {
      while (head < text.length && text[head] === first[head]) {
        head++;
      }
    }
    let tail = 0;
    if (top + index === lastAt && top < old.length - bottom) {
      while (
        tail < Math.min(text.length, last.length) - head &&
        text.at(-1 - tail) === last.at(-1 - tail)
      ) {
        tail++;
      }
    }
    const kept = head === 0 ? [] : start(lines[top] ?? [], head);
    const typed = text.slice(head, text.length - tail);
    const after =
      tail === 0 ? [] : rest(lines[old.length - 1 - bottom] ?? [], last.length - tail);
    const into = kept.at(-1);
    return [
      ...(typed === "" || into === undefined
        ? kept
        : [...kept.slice(0, -1), { ...into, content: into.content + typed }]),
      ...(typed !== "" && into === undefined
        ? [{ content: typed, kind: undefined }]
        : []),
      ...after,
    ];
  });

  return [...lines.slice(0, top), ...edited, ...lines.slice(lines.length - bottom)];
}
