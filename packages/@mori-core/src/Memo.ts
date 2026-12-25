/**
 * Remembers what a pure function read from recent texts.
 *
 * An edit changes one cell and an engine then analyzes the whole document, so an engine
 * reads every cell again to learn what it knew. A reading that depends on the text alone
 * is made once and shared by every revision, runtime, and notebook that holds the text.
 *
 * @example
 * ```ts
 * import * as Memo from "@mori/core/Memo";
 *
 * const parse = Memo.byText((code) => expensiveParse(code));
 * parse("a = 1") === parse("a = 1"); // true
 * ```
 *
 * @module
 */

/** How much a memo keeps. The texts read longest ago leave first. */
export interface Limits {
  /** Defaults to 8,192 texts, more than the cells of the documents people edit. */
  readonly texts?: number | undefined;
  /**
   * The characters of all texts it keeps, apart from the newest text, which always stays.
   *
   * Defaults to 512 Ki. A syntax tree takes up to about 100 bytes for each character it
   * was read from, so this stands for some 50 MB of readings.
   */
  readonly characters?: number | undefined;
}

/**
 * Answers `read`, which it calls once for each text it still remembers.
 *
 * Every caller is handed the same value, so nobody may change it. A `read` that throws is
 * called again for the next caller.
 */
export function byText<A>(
  read: (text: string) => A,
  limits: Limits = {},
): (text: string) => A {
  const texts = limits.texts ?? 8192;
  const characters = limits.characters ?? 512 * 1024;
  /** The readings by text, the one asked for longest ago first. */
  const known = new Map<string, { readonly value: A }>();
  let held = 0;

  return (text) => {
    const found = known.get(text);

    if (found !== undefined) {
      known.delete(text);
      known.set(text, found);

      return found.value;
    }
    const value = read(text);

    known.set(text, { value });
    held += text.length;

    for (const oldest of known.keys()) {
      if (known.size === 1 || (known.size <= texts && held <= characters)) {
        break;
      }
      known.delete(oldest);
      held -= oldest.length;
    }

    return value;
  };
}
