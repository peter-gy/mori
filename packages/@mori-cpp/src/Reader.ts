/**
 * Reads one C++ cell on its own: the names it seems to define, the names it mentions, and
 * whether its brackets, texts and conditions end.
 *
 * C++ cannot be read without the types it uses, so this is a proposal. It is enough to put
 * cells in order, and `internal/session.ts` replaces it with what the compiler found. The
 * reader decides alone only what the compiler cannot say about one cell: a cell that does
 * not end would swallow the next one.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import * as Bindings from "@mori/protocol/Bindings";
import type { Schema } from "effect";

/** A cell as the reader sees it. */
export interface Cell extends Cells.Cell {
  /** The macros it defines, which only exist in the text. */
  readonly macros: ReadonlyArray<string>;
  /** Every identifier it mentions outside its own preprocessor names. */
  readonly mentions: ReadonlySet<string>;
  readonly lives: ReadonlyArray<Live>;
}

/** A live value, which the program asks for by its label. */
type Live = Graph.Declared & { readonly label: string };

interface Token {
  readonly kind: "name" | "text" | "number" | "mark" | "directive";
  readonly text: string;
  readonly at: number;
}

const keywords = new Set(
  `alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t
  char16_t char32_t class compl concept const consteval constexpr constinit const_cast
  continue co_await co_return co_yield decltype default delete do double dynamic_cast else
  enum explicit export extern false float for friend goto if inline int long mutable
  namespace new noexcept not not_eq nullptr operator or or_eq private protected public
  register reinterpret_cast requires return short signed sizeof static static_assert
  static_cast struct switch template this thread_local throw true try typedef typeid
  typename union unsigned using virtual void volatile wchar_t while xor xor_eq final
  override import module`.split(/\s+/),
);
/** Keywords that name a type or belong to one. */
const types = new Set(
  "auto bool char char8_t char16_t char32_t const consteval constexpr constinit double float int long mutable short signed static thread_local unsigned void volatile wchar_t inline extern".split(
    " ",
  ),
);
/** The {@link types} that say how something is declared, and leave its type to follow. */
const specifiers = new Set(
  "const consteval constexpr constinit extern inline mutable static thread_local volatile".split(
    " ",
  ),
);
const brackets: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

/** Whether `name` can be a variable in a cell. */
export const isName = (name: string) =>
  /^[A-Za-z]\w*$/.test(name) && !keywords.has(name) && !name.includes("__");

// The lookahead takes the plain characters of a text at once. One by one, a text of a few
// megabytes would use up the memory a pattern may have.
const pattern =
  /(?<space>\s+|\/\/(?:\\\n|[^\n])*|\/\*[\s\S]*?\*\/)|(?<text>(?:u8|[uUL])?R"(?<delimiter>[^()\\\s]{0,16})\([\s\S]*?\)\k<delimiter>"|(?:u8|[uUL])?"(?:(?=(?<plain>[^"\\\n]+))\k<plain>|\\[\s\S])*"|(?:u8|[uUL])?'(?:\\[\s\S]|[^'\\\n])+')|(?<number>\.?\d(?:'?[\w.]|(?<=[eEpP])[+-])*)|(?<name>[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)|(?<mark>::|->|\+\+|--|<<=|>>=|<=>|<<|[-+*/%&|^=!<>]=|&&|\|\||[\s\S])/gy;

/** An error that keeps a cell from joining a program. */
function broken(code: string, at: number, message: string): Graph.Diagnostic {
  const before = code.slice(0, at).split("\n");
  const start = { line: before.length - 1, character: before.at(-1)?.length ?? 0 };

  return {
    source: "cpp",
    kind: "syntax-error",
    severity: "error",
    message,
    range: { start, end: { ...start, character: start.character + 1 } },
    related: [],
  };
}

/** The names that mark the cells of a program and serve its output. */
const reserved = /\b__mori_/;
const belongs = "Names that start with __mori_ belong to the engine";

/** Splits code into tokens, and finds the first thing that does not end. */
function scan(code: string) {
  const tokens: Array<Token> = [];
  const open: Array<Token> = [];
  const conditions: Array<Token> = [];
  let error: Graph.Diagnostic | null = null;
  let lineStart = true;

  const fail = (at: number, message: string) => {
    error ??= broken(code, at, message);
  };

  pattern.lastIndex = 0;
  for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
    const { index: at, groups = {} } = match;
    const [text] = match;

    if (groups.space !== undefined) {
      lineStart ||= text.includes("\n");
      continue;
    }
    if (text === "#" && lineStart) {
      const line =
        /^#(?:\\\n|\/\*[\s\S]*?\*\/|[^\n])*/.exec(code.slice(at))?.[0] ?? "#";
      const token: Token = { kind: "directive", text: line, at };

      tokens.push(token);
      if (reserved.test(line)) {
        fail(at, belongs);
      }
      if (/^#\s*if/.test(line)) {
        conditions.push(token);
      } else if (/^#\s*endif/.test(line) && conditions.pop() === undefined) {
        fail(at, "This #endif has no #if in the cell");
      }
      pattern.lastIndex = at + line.length;
      continue;
    }
    lineStart = false;
    const kind =
      groups.text !== undefined
        ? "text"
        : groups.number !== undefined
          ? "number"
          : groups.name !== undefined
            ? "name"
            : "mark";
    const token: Token = { kind, text, at };

    tokens.push(token);
    if (kind === "name" && reserved.test(text)) {
      fail(at, belongs);
    }
    if (kind !== "mark") {
      continue;
    }
    if (text === '"' || text === "'") {
      fail(at, `The text that starts with ${text} does not end`);
    } else if (text === "/" && code[at + 1] === "*") {
      fail(at, "The comment that starts with /* does not end");
    } else if (brackets.has(text)) {
      open.push(token);
    } else if ([...brackets.values()].includes(text)) {
      const last = open.pop();

      if (last === undefined || brackets.get(last.text) !== text) {
        fail(at, `This ${text} closes nothing`);
      }
    }
  }
  const [left] = open;
  const [condition] = conditions;

  if (left !== undefined) {
    fail(left.at, `The ${left.text} is not closed`);
  }
  if (condition !== undefined) {
    fail(condition.at, "This #if has no #endif in the cell");
  }

  return { tokens, error };
}

/** Where the bracket at `start` closes, or the end. */
function closing(tokens: ReadonlyArray<Token>, start: number): number {
  let depth = 0;

  for (let at = start; at < tokens.length; at++) {
    const text = tokens[at]?.kind === "mark" ? (tokens[at]?.text ?? "") : "";

    if (brackets.has(text)) {
      depth += 1;
    } else if ([")", "]", "}"].includes(text)) {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }

  return tokens.length;
}

/** Where the template arguments that start at `start` end, or `start` when they do not. */
function angled(tokens: ReadonlyArray<Token>, start: number): number {
  if (tokens[start]?.text !== "<") {
    return start;
  }
  let depth = 0;

  for (let at = start; at < tokens.length; at++) {
    const { text = "" } = tokens[at] ?? {};

    if (brackets.has(text)) {
      at = closing(tokens, at);
    } else if (text === "<") {
      depth += 1;
    } else if (text === ">" || text === ">>") {
      depth -= text.length;
      if (depth <= 0) {
        return at + 1;
      }
    } else if (text === ";") {
      return start;
    }
  }

  return start;
}

/** The names the top level of a cell declares, in order, with where. */
function declared(tokens: ReadonlyArray<Token>): Map<string, Token> {
  const names = new Map<string, Token>();
  const add = (token: Token | undefined) => {
    // Each cell can hold a program with a `main` of its own.
    if (
      token?.kind === "name" &&
      token.text !== "main" &&
      !keywords.has(token.text) &&
      !names.has(token.text)
    ) {
      names.set(token.text, token);
    }
  };
  const is = (at: number, text: string) => tokens[at]?.text === text;

  /** Reads the declarators of a declaration, from the first name on. */
  const declarators = (start: number) => {
    let at = start;

    while (at < tokens.length) {
      while (["*", "&", "&&", "const"].includes(tokens[at]?.text ?? "")) {
        at += 1;
      }
      if (is(at, "[")) {
        const end = closing(tokens, at);

        tokens.slice(at + 1, end).forEach(add);
        at = end + 1;
      } else if (is(at, "(")) {
        // `int (*f)(int)`: the name sits behind the star.
        add(tokens.slice(at, closing(tokens, at)).find(({ kind }) => kind === "name"));
        at = closing(tokens, at) + 1;
      } else if (tokens[at]?.kind === "name" && !is(at + 1, "::")) {
        add(tokens[at]);
        at += 1;
      } else {
        return;
      }
      // The initializer or the body, up to the next declarator.
      while (at < tokens.length && !is(at, ",") && !is(at, ";")) {
        const body = is(at, "{");

        at = brackets.has(tokens[at]?.text ?? "") ? closing(tokens, at) + 1 : at + 1;
        if (body && !is(at, ",") && !is(at, ";")) {
          return;
        }
      }
      if (!is(at, ",")) {
        return;
      }
      at += 1;
    }
  };

  /** Reads one declaration or statement at `start`. */
  const statement = (start: number) => {
    let at = start;

    for (;;) {
      if (is(at, "template")) {
        at = Math.max(angled(tokens, at + 1), at + 1);
      } else if (is(at, "requires") || is(at, "&&") || is(at, "||")) {
        // A constraint is a name with its arguments or something in brackets.
        at += 1;
        if (is(at, "(")) {
          at = closing(tokens, at) + 1;
        } else {
          at = angled(tokens, at + 1);
          while (is(at, "::")) {
            at = angled(tokens, at + 2);
          }
        }
      } else if (is(at, "[") && is(at + 1, "[")) {
        at = closing(tokens, at) + 1;
      } else {
        break;
      }
    }
    const { text = "" } = tokens[at] ?? {};

    if (text === "namespace" || text === "concept") {
      add(tokens[at + 1]);
    } else if (text === "using") {
      if (is(at + 2, "=")) {
        add(tokens[at + 1]);
      }
    } else if (text === "typedef") {
      let end = at;

      while (end < tokens.length && !is(end, ";")) {
        end = brackets.has(tokens[end]?.text ?? "")
          ? closing(tokens, end) + 1
          : end + 1;
      }
      add(tokens[end - 1]);
    } else if (["struct", "class", "union", "enum"].includes(text)) {
      const scoped = text === "enum" && (is(at + 1, "class") || is(at + 1, "struct"));

      at += scoped ? 2 : 1;
      if (!is(at, "{")) {
        add(tokens[at]);
        at += 1;
      }
      while (at < tokens.length && !is(at, "{") && !is(at, ";")) {
        if (tokens[at]?.kind === "name" && !is(at - 1, ":") && !is(at - 1, "::")) {
          break;
        }
        at += 1;
      }
      if (text === "enum" && !scoped && is(at, "{")) {
        const end = closing(tokens, at);

        for (let next = at + 1; next < end; next++) {
          if (is(next - 1, "{") || is(next - 1, ",")) {
            add(tokens[next]);
          }
          next = brackets.has(tokens[next]?.text ?? "") ? closing(tokens, next) : next;
        }
      }
      declarators(is(at, "{") ? closing(tokens, at) + 1 : at);
    } else {
      let typed = false;

      while (at < tokens.length) {
        const { kind, text: word = "" } = tokens[at] ?? {};

        if (types.has(word)) {
          typed ||= !specifiers.has(word);
          at += 1;
        } else if (kind === "name" && !keywords.has(word) && !typed) {
          // A type such as `std::map<K, V>`, with its qualifiers.
          typed = true;
          at = angled(tokens, at + 1);
          while (is(at, "::")) {
            at = angled(tokens, at + 2);
          }
        } else {
          break;
        }
      }
      const { kind, text: word = "" } = tokens[at] ?? {};
      const declares =
        typed &&
        at > start &&
        (kind === "name" ||
          (["*", "&", "&&", "["].includes(word) &&
            (types.has(tokens[start]?.text ?? "") ||
              (word !== "[" && /^(?:=|;|\{|,)$/.test(tokens[at + 2]?.text ?? "")))) ||
          (word === "(" && is(at + 1, "*")));

      if (declares && !keywords.has(word)) {
        declarators(at);
      }
    }
  };

  let fresh = true;

  for (let at = 0; at < tokens.length; at++) {
    if (fresh) {
      statement(at);
      fresh = false;
    }
    const { text = "", kind } = tokens[at] ?? {};

    if (kind === "directive" || text === ";") {
      fresh = true;
    } else if (brackets.has(text)) {
      at = closing(tokens, at);
      fresh = text === "{" && tokens[at + 1]?.text !== ";";
    }
  }

  return names;
}

/**
 * Names that a cell declares inside something, such as parameters, members and the
 * variables of a loop. They often share their name with a variable of another cell.
 */
function inner(tokens: ReadonlyArray<Token>): Set<string> {
  const names = new Set<string>();

  for (const [at, { kind, text }] of tokens.entries()) {
    const before = tokens[at - 1];
    const typed =
      before !== undefined &&
      ((before.kind === "name" &&
        (types.has(before.text) ||
          before.text === "typename" ||
          !keywords.has(before.text))) ||
        [">", "*", "&", "&&", "..."].includes(before.text));

    if (
      kind === "name" &&
      typed &&
      !keywords.has(text) &&
      ([",", ")", ";", "=", "{", "[", ":", "("].includes(tokens[at + 1]?.text ?? "") ||
        // The last parameter of a template, but not the type in `vector<const Row>`.
        (tokens[at + 1]?.text === ">" && !types.has(before.text)))
    ) {
      // `a * b;` looks like a declaration as well, so an operator needs a type before it.
      const type = tokens[at - 2];

      if (
        before.kind === "name" ||
        before.text === ">" ||
        (type !== undefined &&
          (types.has(type.text) ||
            type.text === ">" ||
            /^[(,;{]$/.test(tokens[at - 3]?.text ?? ";")))
      ) {
        names.add(text);
      }
    }
  }

  return names;
}

/** What a literal argument stands for, or undefined for anything else. */
function literal(tokens: ReadonlyArray<Token>): string | number | boolean | undefined {
  const [first, second, ...rest] = tokens;

  if (first === undefined || rest.length > 0) {
    return undefined;
  }
  if (second !== undefined) {
    const value = first.text === "-" ? literal([second]) : undefined;

    return typeof value === "number" ? -value : undefined;
  }
  if (first.kind === "number") {
    const value = Number(first.text.replaceAll(/'|(?<=\d|\.)[fFlLuU]+$/g, ""));

    return Number.isFinite(value) ? value : undefined;
  }
  if (first.kind === "text" && first.text.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(first.text);

      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }

  return first.text === "true" ? true : first.text === "false" ? false : undefined;
}

/** A step that splits a range into a hundred or a few hundred parts, such as 0.01 or 10. */
function stepOf(min: number, max: number, whole: boolean): number {
  const step = 10 ** Math.floor(Math.log10((max - min) / 100 || 1));

  return whole ? Math.max(1, step) : step;
}

/** The nearest value to `value` that a slider from `min` in steps of `step` can take. */
const onGrid = (value: number, min: number, max: number, step: number) => {
  const digits = Math.max(0, Math.ceil(-Math.log10(step))) + 2;
  const near = min + Math.round((value - min) / step) * step;

  return Number((near > max ? near - step : near).toFixed(Math.min(digits, 20)));
};

/** Reads the value and control of `slider(…)`, `toggle(…)` or `input(…)`. */
function control(
  kind: string,
  values: ReadonlyArray<string | number | boolean | undefined>,
): { readonly value: Schema.Json; readonly control: Bindings.Control } | string {
  const [first, second, third, fourth] = values;

  if (kind === "toggle") {
    return first === undefined && values.length === 0
      ? { value: false, control: { kind: "boolean" } }
      : typeof first === "boolean"
        ? { value: first, control: { kind: "boolean" } }
        : "toggle takes a label and true or false";
  }
  if (kind === "input") {
    return first === undefined && values.length === 0
      ? { value: "", control: { kind: "text" } }
      : typeof first === "string"
        ? { value: first, control: { kind: "text" } }
        : "input takes a label and a text to start with";
  }
  if (
    typeof first !== "number" ||
    typeof second !== "number" ||
    values.slice(2).some((value) => typeof value !== "number") ||
    values.length > 4
  ) {
    return "slider takes a label and plain numbers: slider(label, min, max, start, step). It has its range before the cell runs, so a variable cannot give it";
  }
  const step =
    typeof fourth === "number"
      ? fourth
      : stepOf(
          first,
          second,
          [first, second, third ?? 0].every((value) => Number.isInteger(value)),
        );

  if (!(first < second) || !(step > 0)) {
    return "slider needs a min below its max and a step above zero";
  }
  const range = {
    kind: "number",
    min: first,
    max: second,
    step,
    // A step that the author did not ask for only paces the slider.
    ...(fourth === undefined && { continuous: true as const }),
  } as const;
  const start = typeof third === "number" ? third : (first + second) / 2;
  const value = fourth === undefined ? start : onGrid(start, first, second, step);

  return start < first || start > second || !Bindings.accepts(range, value)
    ? `slider cannot start at ${start}, which is outside ${first} to ${second}`
    : { value, control: range };
}

const widgets = new Set(["slider", "toggle", "input"]);

/** The live values a cell declares, such as `auto rate = slider("Rate", 0, 1);`. */
function livesIn(tokens: ReadonlyArray<Token>): ReadonlyArray<Live> {
  const lives: Array<Live> = [];

  for (let at = 0; at < tokens.length; at++) {
    const { text = "" } = tokens[at] ?? {};
    const name = tokens[at - 2];

    if (!widgets.has(text) || tokens[at + 1]?.text !== "(") {
      at = brackets.has(text) ? closing(tokens, at) : at;
      continue;
    }
    if (tokens[at - 1]?.text !== "=" || name?.kind !== "name") {
      continue;
    }
    const end = closing(tokens, at + 1);
    const parts: Array<Array<Token>> = [[]];

    for (let next = at + 2; next < end; next++) {
      const token = tokens[next];

      if (token?.text === ",") {
        parts.push([]);
      } else if (token !== undefined) {
        parts.at(-1)?.push(token);
      }
    }
    const [label, ...values] = parts.map(literal);
    const made =
      typeof label === "string"
        ? control(text, values)
        : `${text} takes its label first, as a text in quotes`;
    // Any mention beside the declaration, also in a function, may read the value.
    const read =
      tokens.filter((token) => token.kind === "name" && token.text === name.text)
        .length > 1;
    const base = {
      kind: "live",
      name: name.text,
      label: typeof label === "string" ? label : name.text,
      read,
    } as const;

    lives.push(
      typeof made === "string"
        ? { ...base, problem: made }
        : { ...base, ...made, problem: null },
    );
    at = end;
  }

  return lives;
}

/** The import or export a composite host wrote, or null for a person's code. */
function formOf(code: string): Graph.Form | null {
  const load = /^auto (\w+) = mori::load\((?:nullptr|"([^"]*)")\);$/.exec(code.trim());
  const store = /^mori::store\((\w+)\);$/.exec(code.trim());

  if (load?.[1] !== undefined) {
    return { kind: "load", name: load[1], handle: load[2] ?? null };
  }

  return store?.[1] === undefined ? null : { kind: "export", name: store[1] };
}

/** Reads a cell. */
export function read(code: string): Cell {
  const form = formOf(code);

  if (form !== null) {
    const names = "name" in form ? [form.name] : [];

    return {
      defs: form.kind === "load" ? names : [],
      reads: form.kind === "load" ? [] : names,
      error: null,
      form,
      macros: [],
      mentions: new Set(names),
      lives: [],
    };
  }
  const { tokens, error } = scan(code);
  const directives = tokens.filter(({ kind }) => kind === "directive");
  const program = tokens.filter(({ kind }) => kind !== "directive");
  const macros = directives.flatMap(({ text, at }) => {
    const name = /^#\s*define\s+(\w+)/.exec(text)?.[1];

    return name === undefined ? [] : [{ name, at: at + text.indexOf(name) }];
  });
  const found = error === null ? declared(program) : new Map<string, Token>();
  const mentions = new Set<string>();

  for (const [index, { kind, text }] of program.entries()) {
    const before = program[index - 1]?.text;

    if (kind === "name" && !keywords.has(text) && before !== "." && before !== "->") {
      mentions.add(text);
    }
  }
  for (const { text } of directives) {
    for (const name of text
      .replace(/^#\s*(?:define\s+)?\w+/, "")
      .match(/[A-Za-z_]\w*/g) ?? []) {
      mentions.add(name);
    }
  }
  const locals = inner(program);
  const defs = [...new Set([...macros.map(({ name }) => name), ...found.keys()])];
  const position = (at: number, size: number): Graph.Range => {
    const before = code.slice(0, at).split("\n");
    const line = before.length - 1;
    const character = before.at(-1)?.length ?? 0;

    return { start: { line, character }, end: { line, character: character + size } };
  };

  return {
    defs,
    reads: [...mentions].filter((name) => !defs.includes(name) && !locals.has(name)),
    sites: new Map([
      ...macros.map(({ name, at }) => [name, position(at, name.length)] as const),
      ...[...found].map(([name, { at }]) => [name, position(at, name.length)] as const),
    ]),
    error,
    form: null,
    macros: macros.map(({ name }) => name),
    mentions,
    lives: error === null ? livesIn(program) : [],
  };
}
