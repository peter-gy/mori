/**
 * The Shiki highlighter behind `CodeTokens`, loaded on demand in a chunk of its own.
 *
 * It runs Shiki's core with the JavaScript regex engine, so it needs no WebAssembly,
 * and loads each grammar from `@shikijs/langs` the first time code of its language
 * mounts. Python loads SQL and Markdown too, because marimo cells hold SQL in
 * `mo.sql(f"""...""")` and Markdown in `mo.md(r"""...""")`, and those bodies are
 * colored in their own language. Malloy loads SQL for the same reason, for its
 * `duckdb.sql("""...""")` sources. Malloy's grammar comes from
 * `@malloydata/syntax-highlight`.
 *
 * Two things keep it out of the way of someone who scrolls or types. {@link load}
 * translates a grammar's patterns in short slices and lets the page draw in between,
 * because Shiki would translate them all at once with the first code it colors. And
 * {@link tokenize} remembers each line by its text and the state it starts in, so a
 * keystroke in a long cell colors the line it changed and not the whole cell.
 *
 * The theme names each token's kind as a `--code-*` custom property, such as
 * `var(--code-keyword)`, and {@link tokenize} reports that kind, so `style.css` decides
 * every color and weight.
 *
 * @module
 */
import type {
  GrammarState,
  LanguageInput,
  LanguageRegistration,
  ThemeRegistration,
} from "shiki/core";
import { createHighlighterCore } from "shiki/core";
import {
  createJavaScriptRegexEngine,
  defaultJavaScriptRegexConstructor,
} from "shiki/engine/javascript";
import { Predicate } from "effect";
import type { Language } from "./Code.ts";

/** One run of code in one color. */
export interface Token {
  readonly content: string;
  /** The token's kind, such as `keyword`, or undefined for plain code. */
  readonly kind: string | undefined;
}

/** Code as lines of tokens. */
export type Lines = ReadonlyArray<ReadonlyArray<Token>>;

const kind = (name: string) => `var(--code-${name})`;

/**
 * mori's light theme. Keywords are pine, strings and numbers bark, and comments
 * muted, starting from the scopes GitHub's light theme colors.
 */
const theme: ThemeRegistration = {
  name: "mori",
  type: "light",
  fg: kind("plain"),
  bg: "transparent",
  settings: [
    { settings: { foreground: kind("plain") } },
    {
      scope: ["comment", "punctuation.definition.comment", "string.comment"],
      settings: { foreground: kind("comment") },
    },
    {
      scope: [
        "keyword",
        "storage",
        "storage.type",
        "storage.modifier",
        "keyword.operator.new",
        "keyword.operator.expression",
        "keyword.operator.logical.python",
        "keyword.operator.word",
        "variable.language",
        "entity.name.tag",
      ],
      settings: { foreground: kind("keyword") },
    },
    {
      scope: [
        "keyword.operator",
        "storage.type.function.arrow",
        "punctuation",
        "meta.brace",
        "punctuation.definition.template-expression",
        "punctuation.section.embedded",
      ],
      settings: { foreground: kind("punctuation") },
    },
    {
      scope: [
        "string",
        "string.quoted",
        "string.template",
        "string.regexp",
        "punctuation.definition.string",
        "markup.inline.raw",
        "markup.raw",
        "markup.fenced_code",
      ],
      settings: { foreground: kind("string") },
    },
    {
      scope: [
        "constant.numeric",
        "constant.language",
        "constant.character",
        "support.constant",
        "constant.other",
      ],
      settings: { foreground: kind("number") },
    },
    {
      scope: [
        "entity.name.function",
        "support.function",
        "variable.function",
        "meta.function-call.generic",
        "markup.underline.link",
        "string.other.link",
      ],
      settings: { foreground: kind("function") },
    },
    {
      scope: [
        "entity.name.type",
        "entity.name.class",
        "entity.other.inherited-class",
        "support.type",
        "support.class",
        "storage.type.sql",
        "meta.decorator",
        "entity.name.function.decorator",
      ],
      settings: { foreground: kind("type") },
    },
    {
      scope: [
        "markup.heading",
        "entity.name.section",
        "punctuation.definition.heading",
        "markup.bold",
      ],
      settings: { foreground: kind("heading") },
    },
    { scope: ["markup.quote", "markup.list"], settings: { foreground: kind("plain") } },
  ],
};

type Grammar = Exclude<Language, "text">;

const grammars: Record<Grammar, () => LanguageInput> = {
  hurl: () => import("@shikijs/langs/hurl"),
  javascript: () => import("@shikijs/langs/javascript"),
  lua: () => import("@shikijs/langs/lua"),
  malloy: () => import("./malloyGrammar.ts"),
  markdown: () => import("@shikijs/langs/markdown"),
  python: () => import("@shikijs/langs/python"),
  r: () => import("@shikijs/langs/r"),
  sql: () => import("@shikijs/langs/sql"),
};

/** The grammars a language's code needs, embedded languages included. */
const needs: Record<Language, ReadonlyArray<Grammar>> = {
  hurl: ["hurl"],
  javascript: ["javascript"],
  lua: ["lua"],
  malloy: ["malloy", "sql"],
  text: [],
  markdown: ["markdown"],
  python: ["python", "sql", "markdown"],
  r: ["r"],
  sql: ["sql"],
};

/** The patterns translated so far, which the engine reads before it translates one. */
const patterns = new Map<string, RegExp | Error>();

const highlighter = createHighlighterCore({
  themes: [theme],
  langs: [],
  engine: createJavaScriptRegexEngine({ cache: patterns }),
});

/** The longest a load works before the page may draw, in milliseconds. */
const slice = 6;

/** Lets the page draw and answer before the work goes on. */
const pause = () =>
  new Promise<void>((resume) => {
    setTimeout(resume, 0);
  });

const patternKeys = new Set(["match", "begin", "end", "while"]);

/** Every pattern a grammar holds. */
function* patternsOf(node: unknown): Generator<string> {
  if (Array.isArray(node)) {
    for (const item of node) {
      yield* patternsOf(item);
    }
  } else if (Predicate.isObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") {
        if (patternKeys.has(key)) {
          yield value;
        }
      } else {
        yield* patternsOf(value);
      }
    }
  }
}

/** Translates a grammar's patterns ahead of the first code that needs them. */
async function translate(registrations: ReadonlyArray<LanguageRegistration>) {
  let started = performance.now();
  for (const pattern of patternsOf(registrations)) {
    if (patterns.has(pattern)) {
      continue;
    }
    try {
      patterns.set(pattern, defaultJavaScriptRegexConstructor(pattern));
    } catch {
      // Shiki completes some patterns before it uses them, so one that fails here may
      // still work there. The engine reports one that doesn't.
    }
    if (performance.now() - started > slice) {
      await pause();
      started = performance.now();
    }
  }
}

const loading = new Map<Language, Promise<void>>();
const loaded = new Set<Language>();
let shiki: Awaited<typeof highlighter> | undefined;

const isRegistrations = (value: unknown): value is Array<LanguageRegistration> =>
  Array.isArray(value);

const grammar = (language: Grammar) => {
  let pending = loading.get(language);

  if (pending === undefined) {
    pending = highlighter
      .then(async (resolved) => {
        const module: unknown = await grammars[language]();
        const registrations =
          Predicate.isObject(module) && "default" in module ? module.default : module;
        if (isRegistrations(registrations)) {
          await translate(registrations);
          await resolved.loadLanguage(...registrations);
          // The browser compiles a grammar's expressions the first time they run, which
          // would otherwise add to the render of the first cell in color.
          await pause();
          resolved.codeToTokensBase("a", { lang: language, theme: "mori" });
          await pause();
        }
        shiki = resolved;
        loaded.add(language);
      })
      .catch((error: unknown) => {
        // A failed load is tried again by the next mount rather than remembered.
        loading.delete(language);
        throw error;
      });
    loading.set(language, pending);
  }

  return pending;
};

/** Loads Shiki and the grammars `language` needs. Loads each grammar once. */
export const load = async (language: Language): Promise<void> => {
  await Promise.all(needs[language].map(grammar));
};

/** Whether {@link tokenize} colors `language` now. */
export const has = (language: Language): boolean =>
  needs[language].every((name) => loaded.has(name));

const kindOf = (color: string | undefined) => {
  const match = color === undefined ? null : /^var\(--code-([a-z]+)\)$/.exec(color);

  return match?.[1] === undefined || match[1] === "plain" ? undefined : match[1];
};

const plain = (code: string): Array<ReadonlyArray<Token>> =>
  code
    .split("\n")
    .map((line) => (line === "" ? [] : [{ content: line, kind: undefined }]));

/** A line's tokens, and the state the line after it starts in. */
interface Line {
  readonly tokens: ReadonlyArray<Token>;
  readonly next: GrammarState | undefined;
}

/** Lines tokenized before, by the state they start in and their text. */
const lines = new Map<GrammarState | Language, Map<string, Line>>();
let lineCount = 0;
const lineLimit = 20_000;

/** The states lines have ended in, by language, each once so that it can key a map. */
const states = new Map<Language, Array<GrammarState>>();

function sameState(language: Language, state: GrammarState): GrammarState {
  const stack = state.getInternalStack();
  const known = states.get(language) ?? [];
  const found = known.find((other) => {
    const earlier = other.getInternalStack();
    return stack !== undefined && earlier !== undefined && stack.equals(earlier);
  });
  if (found !== undefined) {
    return found;
  }
  states.set(language, [...known, state]);
  return state;
}

const colored = (code: string, language: Language): Array<ReadonlyArray<Token>> => {
  const core = shiki;
  if (core === undefined || !loaded.has(language)) {
    return plain(code);
  }
  if (lineCount > lineLimit) {
    lines.clear();
    states.clear();
    lineCount = 0;
  }

  let state: GrammarState | undefined;
  return code.split(/\r?\n/).map((text) => {
    const from = state ?? language;
    let known = lines.get(from);
    if (known === undefined) {
      known = new Map();
      lines.set(from, known);
    }
    let line = known.get(text);
    if (line === undefined) {
      const drawn = core.codeToTokensBase(text, {
        lang: language,
        theme: "mori",
        ...(state !== undefined && { grammarState: state }),
      });
      const next = core.getLastGrammarState(drawn);
      line = {
        tokens: drawn.flatMap((tokens) =>
          tokens.map((token) => ({
            content: token.content,
            kind: kindOf(token.color),
          })),
        ),
        next: next === undefined ? undefined : sameState(language, next),
      };
      known.set(text, line);
      lineCount++;
    }
    state = line.next;
    return line.tokens;
  });
};

/** Appends `next` to `lines`, the first line of `next` continuing the last of `lines`. */
const join = (lines: Array<ReadonlyArray<Token>>, next: Lines) => {
  const [first = [], ...rest] = next;
  const last = lines.at(-1);

  if (last === undefined) {
    lines.push(first);
  } else {
    // Lines are shared with every other cell that has them, so none is changed in place.
    lines[lines.length - 1] = [...last, ...first];
  }
  lines.push(...rest);

  return lines;
};

/**
 * A marimo body's lines below its first with their shared indent removed, so Markdown
 * doesn't read an indented body as a code block, and the indent as tokens to restore.
 */
function dedent(body: string, language: Language): Lines {
  const [first = "", ...rest] = body.split("\n");
  const indent = Math.min(
    ...rest
      .filter((line) => line.trim() !== "")
      .map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0),
  );
  const cut = Number.isFinite(indent) ? indent : 0;
  const head = colored(first, language);
  const lines = colored(rest.map((line) => line.slice(cut)).join("\n"), language);

  return rest.length === 0
    ? head
    : [
        ...head,
        ...lines.map((tokens, at) => {
          const lead = (rest[at] ?? "").slice(0, cut);

          return lead === "" ? tokens : [{ content: lead, kind: undefined }, ...tokens];
        }),
      ];
}

/** A marimo call whose triple-quoted string holds SQL or Markdown. */
const marimoBody = /\bmo\.(sql|md)\(\s*([rRfF]{0,2})("""|''')/g;

/** Python with the bodies of `mo.sql` and `mo.md` colored as SQL and Markdown. */
function python(code: string): Lines {
  const lines: Array<ReadonlyArray<Token>> = [[]];
  let from = 0;

  for (const match of code.matchAll(marimoBody)) {
    const quote = match[3] ?? '"""';
    const open = match.index + match[0].length;
    const close = code.indexOf(quote, open);

    if (close === -1) {
      break;
    }
    const prefix = match[2] ?? "";
    join(
      lines,
      colored(code.slice(from, open - quote.length - prefix.length), "python"),
    );
    join(lines, [[{ content: prefix + quote, kind: "string" }]]);
    join(
      lines,
      dedent(code.slice(open, close), match[1] === "sql" ? "sql" : "markdown"),
    );
    join(lines, [[{ content: quote, kind: "string" }]]);
    from = close + quote.length;
  }

  return join(lines, colored(code.slice(from), "python"));
}

const tokensOf = (code: string, language: Language): Lines =>
  language === "python" ? python(code) : colored(code, language);

const cache = new Map<string, Lines>();
const cacheSize = 400;

/**
 * `code` as lines of tokens in `language`, or as plain lines before its grammars load.
 *
 * A first line that names an engine, such as `%%sql`, is a `marker` token, and the
 * code after it is colored in `language`.
 */
export function tokenize(code: string, language: Language): Lines {
  const key = `${language}\u0000${code}`;
  const cached = cache.get(key);

  if (cached !== undefined) {
    return cached;
  }

  if (!has(language)) {
    return plain(code);
  }
  const marker = code.startsWith("%%") ? (code.split("\n", 1)[0] ?? "") : "";
  const lines =
    marker === ""
      ? tokensOf(code, language)
      : [
          [{ content: marker, kind: "marker" }],
          ...(code.length > marker.length
            ? tokensOf(code.slice(marker.length + 1), language)
            : []),
        ];

  if (cache.size >= cacheSize) {
    cache.delete(cache.keys().next().value ?? "");
  }
  cache.set(key, lines);

  return lines;
}
