/**
 * Finds what each R cell defines and reads, how cells connect, and which cells
 * declare source parameters, live bindings, or composite transfer forms.
 *
 * A cell defines the names its top-level `<-`, `=`, `->`, and `<<-` assignments bind.
 * Names starting with `.` stay private to the cell. Free names split the way
 * `codetools::findGlobals` splits them: a name in call position, such as `c` in
 * `c(1, 2)`, is a function read, and any other free name is a variable read. Formulas,
 * `quote()`, and all of `bquote()` except its `.()` splices stay unevaluated, so their
 * names are not reads. A cell refers to the variables it reads that another cell defines
 * or that base R and the mori prelude do not provide, and to the functions it calls that
 * another cell may define as a function. A value from `mori$load` or `mori$live` is
 * never a function, because R skips non-function bindings when it looks up a call, so a
 * call never reads it. The cells defining a cell's refs are its parents.
 *
 * {@link analyze} publishes the protocol's `multiple-definitions`, `cycle-dependencies`,
 * and `syntax-error` diagnostics. {@link describe} reports `"r"` as the LSP language
 * identifier and extracts source parameters from cells whose statements assign scalar
 * number, string, or boolean literals.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Bindings from "@mori/protocol/Bindings";
import * as Syntax from "@mori/protocol/Syntax";
import type { Schema } from "effect";

type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];
type Range = NonNullable<Diagnostic["range"]>;

/** A cell that reads one transferred value from the host's spool. */
export interface Import {
  readonly kind: "load";
  readonly name: string;
  readonly handle: string | null;
}

/** A cell that writes one variable's value to the host's spool. */
export interface Export {
  readonly kind: "export";
  readonly name: string;
}

/** A cell that declares one live value the runtime binds and updates in place. */
export type Live =
  | {
      readonly kind: "live";
      readonly name: string;
      readonly value: Schema.Json;
      readonly control: Bindings.Control;
      readonly problem: null;
    }
  | {
      readonly kind: "live";
      readonly name: string;
      readonly problem: string;
    };

/** One of the three forms the R runtime recognizes on a single-statement cell. */
export type Form = Import | Export | Live;

/** One parsed cell's static bindings, reads, form, and error. */
export interface Cell {
  readonly text: string | null;
  readonly defs: ReadonlyArray<string>;
  /** Free names the cell reads as values. */
  readonly reads: ReadonlyArray<string>;
  /** Free names the cell only calls, which resolve to functions. */
  readonly calls: ReadonlyArray<string>;
  /** Packages the cell's top-level `library()` and `require()` calls attach. */
  readonly attaches: ReadonlyArray<string>;
  readonly sites: ReadonlyMap<string, Range>;
  readonly error: Diagnostic | null;
  readonly form: Form | null;
}

/** The analysis of one document revision, with the parsed cell behind each id. */
export interface Graph {
  readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
  readonly sources: ReadonlyMap<string, Cell>;
}

const isPrivate = (name: string) => name.startsWith(".") || name.startsWith("_");

const reserved = new Set([
  "if",
  "else",
  "repeat",
  "while",
  "function",
  "for",
  "in",
  "next",
  "break",
  "TRUE",
  "FALSE",
  "NULL",
  "Inf",
  "NaN",
  "NA",
  "NA_integer_",
  "NA_real_",
  "NA_complex_",
  "NA_character_",
  "...",
]);

/** Prelude names that composite bridges never shadow when importing from another engine. */
export const prelude = new Set([
  "mori",
  "theme_mori",
  "scale_color_mori",
  "scale_colour_mori",
  "scale_fill_mori",
]);

/**
 * Core base R functions and constants that composite bridges never shadow, so a foreign
 * binding like Lua's `local c = draw.canvas(...)` never overrides R's `c(...)`.
 */
export const builtins = new Set([
  "c",
  "t",
  "T",
  "F",
  "pi",
  "list",
  "vector",
  "matrix",
  "array",
  "factor",
  "data.frame",
  "as.data.frame",
  "as.numeric",
  "as.integer",
  "as.character",
  "as.logical",
  "as.factor",
  "as.Date",
  "as.POSIXct",
  "is.na",
  "is.null",
  "is.finite",
  "is.numeric",
  "is.character",
  "is.logical",
  "is.data.frame",
  "is.list",
  "length",
  "nrow",
  "ncol",
  "dim",
  "names",
  "colnames",
  "rownames",
  "seq",
  "seq_len",
  "seq_along",
  "rep",
  "rev",
  "sort",
  "unique",
  "duplicated",
  "which",
  "match",
  "any",
  "all",
  "ifelse",
  "switch",
  "stop",
  "warning",
  "message",
  "print",
  "cat",
  "paste",
  "paste0",
  "sprintf",
  "substr",
  "nchar",
  "tolower",
  "toupper",
  "grep",
  "grepl",
  "sub",
  "gsub",
  "strsplit",
  "trimws",
  "sum",
  "prod",
  "mean",
  "median",
  "sd",
  "var",
  "min",
  "max",
  "quantile",
  "IQR",
  "cor",
  "cov",
  "abs",
  "sqrt",
  "exp",
  "log",
  "log10",
  "log2",
  "sin",
  "cos",
  "tan",
  "floor",
  "ceiling",
  "round",
  "trunc",
  "sign",
  "pmin",
  "pmax",
  "cumsum",
  "cumprod",
  "diff",
  "rbind",
  "cbind",
  "apply",
  "lapply",
  "sapply",
  "vapply",
  "mapply",
  "tapply",
  "Reduce",
  "Filter",
  "Map",
  "do.call",
  "with",
  "within",
  "try",
  "tryCatch",
  "library",
  "require",
  "requireNamespace",
  "suppressWarnings",
  "suppressMessages",
  "suppressPackageStartupMessages",
  "invisible",
  "return",
  "set.seed",
  "rnorm",
  "runif",
  "rpois",
  "rbinom",
  "rexp",
  "dnorm",
  "pnorm",
  "qnorm",
  "lm",
  "glm",
  "loess",
  "predict",
  "coef",
  "residuals",
  "fitted",
  "confint",
  "anova",
  "t.test",
  "cor.test",
  "chisq.test",
  "wilcox.test",
  "Sys.sleep",
  "Sys.time",
  "Sys.Date",
  "Sys.getenv",
  "options",
  "getOption",
  "letters",
  "LETTERS",
  "month.name",
  "month.abb",
]);

/** Names R and the mori prelude provide, excluded from refs unless another cell defines them. */
export const provided = new Set([
  ...prelude,
  ...builtins,
  // additional base / stats names that users may still shadow with data frames across engines
  "order",
  "rank",
  "format",
  "range",
  "scale",
  "table",
  "prop.table",
  "summary",
  "str",
  "head",
  "tail",
  "subset",
  "transform",
  "merge",
  "sample",
  "density",
  // base graphics
  "plot",
  "lines",
  "points",
  "abline",
  "hist",
  "barplot",
  "boxplot",
  "pairs",
  "par",
  "legend",
  "title",
  "axis",
  "grid",
  "polygon",
  "rect",
  "segments",
  "text",
  "mtext",
  // datasets
  "mtcars",
  "iris",
  "airquality",
  "faithful",
  "diamonds",
  "mpg",
  "economics",
  "txhousing",
  "midwest",
  "msleep",
  // tidyverse / ggplot2 / scales common functions
  "tibble",
  "tribble",
  "as_tibble",
  "mutate",
  "transmute",
  "filter",
  "select",
  "arrange",
  "summarise",
  "summarize",
  "group_by",
  "ungroup",
  "count",
  "add_count",
  "tally",
  "n",
  "n_distinct",
  "first",
  "last",
  "lag",
  "lead",
  "desc",
  "across",
  "everything",
  "starts_with",
  "ends_with",
  "contains",
  "all_of",
  "any_of",
  "where",
  "if_else",
  "case_when",
  "coalesce",
  "bind_rows",
  "bind_cols",
  "left_join",
  "inner_join",
  "right_join",
  "full_join",
  "semi_join",
  "anti_join",
  "join_by",
  "slice",
  "slice_head",
  "slice_tail",
  "slice_max",
  "slice_min",
  "pull",
  "rename",
  "relocate",
  "distinct",
  "pivot_longer",
  "pivot_wider",
  "drop_na",
  "replace_na",
  "fill",
  "separate_wider_delim",
  "unite",
  "ggplot",
  "aes",
  "geom_point",
  "geom_line",
  "geom_path",
  "geom_col",
  "geom_bar",
  "geom_histogram",
  "geom_density",
  "geom_boxplot",
  "geom_violin",
  "geom_smooth",
  "geom_area",
  "geom_ribbon",
  "geom_segment",
  "geom_hline",
  "geom_vline",
  "geom_abline",
  "geom_text",
  "geom_label",
  "geom_tile",
  "geom_raster",
  "geom_errorbar",
  "geom_linerange",
  "geom_pointrange",
  "geom_jitter",
  "geom_rug",
  "stat_smooth",
  "stat_summary",
  "facet_wrap",
  "facet_grid",
  "vars",
  "labs",
  "xlab",
  "ylab",
  "ggtitle",
  "lims",
  "xlim",
  "ylim",
  "coord_flip",
  "coord_cartesian",
  "coord_fixed",
  "coord_polar",
  "scale_x_continuous",
  "scale_y_continuous",
  "scale_x_discrete",
  "scale_y_discrete",
  "scale_x_log10",
  "scale_y_log10",
  "scale_x_date",
  "scale_y_date",
  "scale_color_manual",
  "scale_colour_manual",
  "scale_fill_manual",
  "scale_color_gradient",
  "scale_fill_gradient",
  "scale_color_viridis_c",
  "scale_color_viridis_d",
  "scale_fill_viridis_c",
  "scale_fill_viridis_d",
  "scale_size",
  "scale_size_continuous",
  "scale_size_area",
  "scale_alpha",
  "scale_linetype",
  "scale_shape",
  "guides",
  "guide_legend",
  "guide_colorbar",
  "theme",
  "theme_minimal",
  "theme_classic",
  "theme_bw",
  "theme_light",
  "theme_void",
  "element_text",
  "element_line",
  "element_rect",
  "element_blank",
  "margin",
  "unit",
  "annotate",
  "expand_limits",
  "expansion",
  "after_stat",
  "label_comma",
  "label_number",
  "label_percent",
  "label_dollar",
  "comma",
  "percent",
  "dollar",
  "number",
]);

/** Whether `name` is an R identifier that can be written unquoted. */
export function isIdentifier(name: string): boolean {
  if (name === "" || reserved.has(name) || isPrivate(name)) {
    return false;
  }

  return /^[A-Za-z][A-Za-z0-9._]*$/.test(name);
}

/** Converts a character offset range in `code` to a protocol LSP Range. */
function range(code: string, start: number, end: number): Range {
  const at = (offset: number) => {
    const clamped = Math.max(0, Math.min(offset, code.length));
    const lines = code.slice(0, clamped).split("\n");

    return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
  };

  return { start: at(start), end: at(end) };
}

function makeError(
  kind: string,
  message: string,
  at: Range | null,
  related: Diagnostic["related"] = [],
): Diagnostic {
  return {
    source: "r",
    kind,
    severity: "error",
    message,
    range: at,
    related,
  };
}

// --- Lexer ---

type TokenKind =
  | "ident"
  | "number"
  | "string"
  | "keyword"
  | "op"
  | "punct"
  | "newline"
  | "eof";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

class ParseError extends Error {
  readonly start: number;
  readonly end: number;

  constructor(message: string, start: number, end: number) {
    super(message);
    this.start = start;
    this.end = end;
  }
}

const isIdentStart = (ch: string) => /[A-Za-z]/.test(ch);
const isIdentPart = (ch: string) => /[A-Za-z0-9._]/.test(ch);
const isDigit = (ch: string) => /[0-9]/.test(ch);

const closingBracket = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

function readRawString(code: string, start: number): Token | null {
  const prefix = code[start];

  if (prefix !== "r" && prefix !== "R") {
    return null;
  }
  const quote = code[start + 1];

  if (quote !== '"' && quote !== "'") {
    return null;
  }
  let pos = start + 2;
  let dashes = 0;

  while (code[pos] === "-") {
    dashes++;
    pos++;
  }
  const open = code[pos];
  const close = open === undefined ? undefined : closingBracket.get(open);

  if (close === undefined) {
    throw new ParseError("Invalid raw string delimiter", start, pos + 1);
  }
  pos++;
  const terminator = close + "-".repeat(dashes) + quote;
  const endIdx = code.indexOf(terminator, pos);

  if (endIdx === -1) {
    throw new ParseError("Unterminated raw string literal", start, code.length);
  }
  const value = code.slice(pos, endIdx);
  const end = endIdx + terminator.length;

  return { kind: "string", value, raw: code.slice(start, end), start, end };
}

function unescapeRString(raw: string): string {
  let out = "";

  for (let i = 1; i < raw.length - 1; i++) {
    const ch = raw[i];

    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];

    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "\\":
        out += "\\";
        break;
      case '"':
        out += '"';
        break;
      case "'":
        out += "'";
        break;
      case "x": {
        const hex = raw.slice(i + 1, i + 3);
        const match = /^[0-9a-fA-F]{1,2}/.exec(hex);

        if (match !== null) {
          out += String.fromCodePoint(Number.parseInt(match[0], 16));
          i += match[0].length;
        }
        break;
      }
      case "u": {
        const rest = raw.slice(i + 1);
        const braced = /^\{([0-9a-fA-F]{1,4})\}/.exec(rest);
        const plain = /^[0-9a-fA-F]{1,4}/.exec(rest);

        if (braced !== null) {
          out += String.fromCodePoint(Number.parseInt(braced[1], 16));
          i += braced[0].length;
        } else if (plain !== null) {
          out += String.fromCodePoint(Number.parseInt(plain[0], 16));
          i += plain[0].length;
        }
        break;
      }
      case "U": {
        const rest = raw.slice(i + 1);
        const braced = /^\{([0-9a-fA-F]{1,8})\}/.exec(rest);
        const plain = /^[0-9a-fA-F]{1,8}/.exec(rest);

        if (braced !== null) {
          out += String.fromCodePoint(Number.parseInt(braced[1], 16));
          i += braced[0].length;
        } else if (plain !== null) {
          out += String.fromCodePoint(Number.parseInt(plain[0], 16));
          i += plain[0].length;
        }
        break;
      }
      default:
        out += next ?? "";
        break;
    }
  }

  return out;
}

const multiOps = [
  ":::",
  "<<-",
  "->>",
  "<-",
  "->",
  ":=",
  "|>",
  "::",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "**",
];

function tokenize(code: string): Array<Token> {
  const tokens: Array<Token> = [];
  let pos = 0;

  while (pos < code.length) {
    const ch = code[pos];

    if (ch === " " || ch === "\t" || ch === "\r") {
      pos++;
      continue;
    }

    if (ch === "\n") {
      tokens.push({
        kind: "newline",
        value: "\n",
        raw: "\n",
        start: pos,
        end: pos + 1,
      });
      pos++;
      continue;
    }

    if (ch === "#") {
      while (pos < code.length && code[pos] !== "\n") {
        pos++;
      }
      continue;
    }

    // Raw string r"(...)" / R"(...)"
    if (
      (ch === "r" || ch === "R") &&
      (code[pos + 1] === '"' || code[pos + 1] === "'")
    ) {
      const rawTok = readRawString(code, pos);

      if (rawTok !== null) {
        tokens.push(rawTok);
        pos = rawTok.end;
        continue;
      }
    }

    // Quoted string
    if (ch === '"' || ch === "'") {
      const start = pos;

      pos++;
      while (pos < code.length && code[pos] !== ch) {
        if (code[pos] === "\\") {
          pos += 2;
        } else {
          pos++;
        }
      }
      if (pos >= code.length) {
        throw new ParseError("Unterminated string literal", start, code.length);
      }
      pos++;
      const raw = code.slice(start, pos);

      tokens.push({
        kind: "string",
        value: unescapeRString(raw),
        raw,
        start,
        end: pos,
      });
      continue;
    }

    // Backtick identifier
    if (ch === "`") {
      const start = pos;

      pos++;
      while (pos < code.length && code[pos] !== "`") {
        if (code[pos] === "\\") {
          pos += 2;
        } else {
          pos++;
        }
      }
      if (pos >= code.length) {
        throw new ParseError("Unterminated backtick identifier", start, code.length);
      }
      pos++;
      const raw = code.slice(start, pos);

      tokens.push({
        kind: "ident",
        value: unescapeRString(raw),
        raw,
        start,
        end: pos,
      });
      continue;
    }

    // Number literal (including .5)
    if (isDigit(ch) || (ch === "." && isDigit(code[pos + 1] ?? ""))) {
      const start = pos;

      if (ch === "0" && (code[pos + 1] === "x" || code[pos + 1] === "X")) {
        pos += 2;
        while (pos < code.length && /[0-9a-fA-F.]/.test(code[pos])) {
          pos++;
        }
        if (code[pos] === "p" || code[pos] === "P") {
          pos++;
          if (code[pos] === "+" || code[pos] === "-") {
            pos++;
          }
          while (pos < code.length && isDigit(code[pos])) {
            pos++;
          }
        }
      } else {
        while (pos < code.length && isDigit(code[pos])) {
          pos++;
        }
        if (code[pos] === ".") {
          pos++;
          while (pos < code.length && isDigit(code[pos])) {
            pos++;
          }
        }
        if (code[pos] === "e" || code[pos] === "E") {
          const mark = pos;

          pos++;
          if (code[pos] === "+" || code[pos] === "-") {
            pos++;
          }
          if (isDigit(code[pos] ?? "")) {
            while (pos < code.length && isDigit(code[pos])) {
              pos++;
            }
          } else {
            pos = mark;
          }
        }
      }
      if (code[pos] === "L" || code[pos] === "i") {
        pos++;
      }
      const raw = code.slice(start, pos);

      tokens.push({ kind: "number", value: raw, raw, start, end: pos });
      continue;
    }

    // Identifier or keyword (including .foo or ...)
    if (isIdentStart(ch) || (ch === "." && !isDigit(code[pos + 1] ?? ""))) {
      const start = pos;

      pos++;
      while (pos < code.length && isIdentPart(code[pos])) {
        pos++;
      }
      const raw = code.slice(start, pos);

      tokens.push({
        kind: reserved.has(raw) ? "keyword" : "ident",
        value: raw,
        raw,
        start,
        end: pos,
      });
      continue;
    }

    // Special infix operator %...%
    if (ch === "%") {
      const start = pos;

      pos++;
      while (pos < code.length && code[pos] !== "%" && code[pos] !== "\n") {
        pos++;
      }
      if (code[pos] !== "%") {
        throw new ParseError("Unterminated %...% operator", start, pos);
      }
      pos++;
      const raw = code.slice(start, pos);

      tokens.push({ kind: "op", value: raw, raw, start, end: pos });
      continue;
    }

    // Multi-char operators
    const multi = multiOps.find((op) => code.startsWith(op, pos));

    if (multi !== undefined) {
      tokens.push({
        kind: "op",
        value: multi,
        raw: multi,
        start: pos,
        end: pos + multi.length,
      });
      pos += multi.length;
      continue;
    }

    // Punctuation and single-char operators
    if ("(){}[],;".includes(ch)) {
      tokens.push({ kind: "punct", value: ch, raw: ch, start: pos, end: pos + 1 });
      pos++;
      continue;
    }

    if (String.raw`+-*/^=<>!&|:~$@\?`.includes(ch)) {
      tokens.push({ kind: "op", value: ch, raw: ch, start: pos, end: pos + 1 });
      pos++;
      continue;
    }

    throw new ParseError(`Unexpected character ${JSON.stringify(ch)}`, pos, pos + 1);
  }

  tokens.push({
    kind: "eof",
    value: "",
    raw: "",
    start: code.length,
    end: code.length,
  });

  return tokens;
}

// --- AST ---

type Expr =
  | {
      readonly type: "Ident";
      readonly name: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Number";
      readonly raw: string;
      readonly value: number;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "String";
      readonly raw: string;
      readonly value: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Bool";
      readonly value: boolean;
      readonly start: number;
      readonly end: number;
    }
  | { readonly type: "Null"; readonly start: number; readonly end: number }
  | { readonly type: "Na"; readonly start: number; readonly end: number }
  | {
      readonly type: "Unary";
      readonly op: string;
      readonly arg: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Binary";
      readonly op: string;
      readonly left: Expr;
      readonly right: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Member";
      readonly base: Expr;
      readonly op: string;
      readonly field: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Namespace";
      readonly pkg: string;
      readonly member: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Call";
      readonly callee: Expr;
      readonly args: ReadonlyArray<CallArg>;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Index";
      readonly base: Expr;
      readonly args: ReadonlyArray<CallArg>;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Block";
      readonly body: ReadonlyArray<Expr>;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Paren";
      readonly expr: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Function";
      readonly params: ReadonlyArray<Param>;
      readonly body: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "If";
      readonly cond: Expr;
      readonly thenBranch: Expr;
      readonly elseBranch: Expr | null;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "For";
      readonly variable: string;
      readonly iter: Expr;
      readonly body: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "While";
      readonly cond: Expr;
      readonly body: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Repeat";
      readonly body: Expr;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "Jump";
      readonly keyword: string;
      readonly start: number;
      readonly end: number;
    };

interface CallArg {
  readonly name: string | null;
  readonly value: Expr | null;
}

interface Param {
  readonly name: string;
  readonly defaultExpr: Expr | null;
}

// --- Parser ---

function parseRNumber(raw: string): number {
  const cleaned = raw.endsWith("L") || raw.endsWith("i") ? raw.slice(0, -1) : raw;

  return Number(cleaned);
}

/** Binding power of a binary operator, in the order of R's `?Syntax`. */
function precedence(tok: Token): { bp: number; rightAssoc: boolean } | null {
  if (tok.kind !== "op") {
    return null;
  }
  switch (tok.value) {
    case "?":
      return { bp: 1, rightAssoc: false };
    case "=":
      return { bp: 2, rightAssoc: true };
    case "<-":
    case "<<-":
    case ":=":
      return { bp: 3, rightAssoc: true };
    case "->":
    case "->>":
      return { bp: 4, rightAssoc: false };
    case "~":
      return { bp: 5, rightAssoc: false };
    case "|":
    case "||":
      return { bp: 6, rightAssoc: false };
    case "&":
    case "&&":
      return { bp: 7, rightAssoc: false };
    case "==":
    case "!=":
    case "<":
    case "<=":
    case ">":
    case ">=":
      return { bp: 9, rightAssoc: false };
    case "+":
    case "-":
      return { bp: 10, rightAssoc: false };
    case "*":
    case "/":
      return { bp: 11, rightAssoc: false };
    case "|>":
      return { bp: 12, rightAssoc: false };
    case ":":
      return { bp: 13, rightAssoc: false };
    case "^":
    case "**":
      return { bp: 15, rightAssoc: true };
    default:
      if (tok.value.startsWith("%") && tok.value.endsWith("%")) {
        return { bp: 12, rightAssoc: false };
      }
      return null;
  }
}

function parseProgram(code: string): Array<Expr> {
  const tokens = tokenize(code);
  const eof = tokens.at(-1) ?? {
    kind: "eof" as const,
    value: "",
    raw: "",
    start: 0,
    end: 0,
  };
  let pos = 0;

  const peek = (offset = 0): Token => tokens[pos + offset] ?? eof;
  const next = (): Token => {
    const tok = peek();

    if (tok.kind !== "eof") {
      pos++;
    }

    return tok;
  };
  const skipNewlines = () => {
    while (peek().kind === "newline") {
      pos++;
    }
  };
  const expect = (kind: TokenKind, value?: string): Token => {
    const tok = peek();

    if (tok.kind !== kind || (value !== undefined && tok.value !== value)) {
      throw new ParseError(
        `Expected ${value ?? kind}, found ${tok.raw || "end of input"}`,
        tok.start,
        tok.end,
      );
    }

    return next();
  };

  function parseBody(stopOnBrace: boolean): Array<Expr> {
    const statements: Array<Expr> = [];

    while (true) {
      while (
        peek().kind === "newline" ||
        (peek().kind === "punct" && peek().value === ";")
      ) {
        pos++;
      }
      const tok = peek();

      if (
        tok.kind === "eof" ||
        (stopOnBrace && tok.kind === "punct" && tok.value === "}")
      ) {
        break;
      }
      statements.push(parseExpr(0, stopOnBrace));
      const after = peek();

      if (
        after.kind === "eof" ||
        (stopOnBrace && after.kind === "punct" && after.value === "}")
      ) {
        break;
      }
      if (after.kind === "newline" || (after.kind === "punct" && after.value === ";")) {
        pos++;
      } else {
        throw new ParseError(
          `Unexpected ${after.raw || "token"} after expression`,
          after.start,
          after.end,
        );
      }
    }

    return statements;
  }

  function parseParams(): Array<Param> {
    const params: Array<Param> = [];

    skipNewlines();
    while (!(peek().kind === "punct" && peek().value === ")")) {
      const nameTok = peek();

      if (
        nameTok.kind !== "ident" &&
        !(nameTok.kind === "keyword" && nameTok.value === "...")
      ) {
        throw new ParseError(
          `Expected parameter name, found ${nameTok.raw || "end of input"}`,
          nameTok.start,
          nameTok.end,
        );
      }
      next();
      skipNewlines();
      let defaultExpr: Expr | null = null;

      if (peek().kind === "op" && peek().value === "=") {
        next();
        skipNewlines();
        defaultExpr = parseExpr(0, true);
        skipNewlines();
      }
      params.push({ name: nameTok.value, defaultExpr });
      if (peek().kind === "punct" && peek().value === ",") {
        next();
        skipNewlines();
      } else {
        break;
      }
    }

    return params;
  }

  function parseCallArgs(closing: ")" | "]"): Array<CallArg> {
    const args: Array<CallArg> = [];

    skipNewlines();
    while (!(peek().kind === "punct" && peek().value === closing)) {
      // Empty argument such as df[, 1]
      if (peek().kind === "punct" && peek().value === ",") {
        args.push({ name: null, value: null });
        next();
        skipNewlines();
        continue;
      }
      // Named argument: ident/string = expr (or ident = ,)
      const first = peek();
      let look = 1;

      while (peek(look).kind === "newline") {
        look++;
      }
      const second = peek(look);

      if (
        (first.kind === "ident" ||
          first.kind === "string" ||
          first.kind === "keyword") &&
        second.kind === "op" &&
        second.value === "="
      ) {
        next();
        skipNewlines();
        next(); // '='
        skipNewlines();
        const after = peek();
        const value =
          after.kind === "punct" && (after.value === "," || after.value === closing)
            ? null
            : parseExpr(0, true);

        args.push({ name: first.value, value });
      } else {
        const value = parseExpr(0, true);

        args.push({ name: null, value });
      }
      skipNewlines();
      if (peek().kind === "punct" && peek().value === ",") {
        next();
        skipNewlines();
        if (peek().kind === "punct" && peek().value === closing) {
          args.push({ name: null, value: null });
        }
      } else {
        break;
      }
    }

    return args;
  }

  function parsePrimary(allowNewlineBeforeElse: boolean): Expr {
    const tok = peek();

    // Prefix unary operators
    if (
      tok.kind === "op" &&
      (tok.value === "+" ||
        tok.value === "-" ||
        tok.value === "!" ||
        tok.value === "~" ||
        tok.value === "?")
    ) {
      next();
      skipNewlines();
      const bp =
        tok.value === "~" ? 5 : tok.value === "!" ? 8 : tok.value === "?" ? 1 : 14;
      const arg = parseExpr(bp, allowNewlineBeforeElse);

      return { type: "Unary", op: tok.value, arg, start: tok.start, end: arg.end };
    }

    // Lambda shorthand \(...) body
    if (tok.kind === "op" && tok.value === "\\") {
      next();
      skipNewlines();
      expect("punct", "(");
      const params = parseParams();

      expect("punct", ")");
      skipNewlines();
      const body = parseExpr(0, allowNewlineBeforeElse);

      return { type: "Function", params, body, start: tok.start, end: body.end };
    }

    // Keywords
    if (tok.kind === "keyword") {
      switch (tok.value) {
        case "TRUE":
        case "FALSE":
          next();
          return {
            type: "Bool",
            value: tok.value === "TRUE",
            start: tok.start,
            end: tok.end,
          };
        case "NULL":
          next();
          return { type: "Null", start: tok.start, end: tok.end };
        case "NA":
        case "NA_integer_":
        case "NA_real_":
        case "NA_complex_":
        case "NA_character_":
        case "Inf":
        case "NaN":
          next();
          return { type: "Na", start: tok.start, end: tok.end };
        case "...":
          next();
          return { type: "Ident", name: "...", start: tok.start, end: tok.end };
        case "next":
        case "break":
          next();
          return { type: "Jump", keyword: tok.value, start: tok.start, end: tok.end };
        case "function": {
          next();
          skipNewlines();
          expect("punct", "(");
          const params = parseParams();

          expect("punct", ")");
          skipNewlines();
          const body = parseExpr(0, allowNewlineBeforeElse);

          return { type: "Function", params, body, start: tok.start, end: body.end };
        }
        case "if": {
          next();
          skipNewlines();
          expect("punct", "(");
          skipNewlines();
          const cond = parseExpr(0, true);

          skipNewlines();
          expect("punct", ")");
          skipNewlines();
          const thenBranch = parseExpr(0, allowNewlineBeforeElse);
          let elseBranch: Expr | null = null;

          if (allowNewlineBeforeElse) {
            const saved = pos;

            skipNewlines();
            if (peek().kind === "keyword" && peek().value === "else") {
              next();
              skipNewlines();
              elseBranch = parseExpr(0, allowNewlineBeforeElse);
            } else {
              pos = saved;
            }
          } else if (peek().kind === "keyword" && peek().value === "else") {
            next();
            skipNewlines();
            elseBranch = parseExpr(0, allowNewlineBeforeElse);
          }

          return {
            type: "If",
            cond,
            thenBranch,
            elseBranch,
            start: tok.start,
            end: (elseBranch ?? thenBranch).end,
          };
        }
        case "for": {
          next();
          skipNewlines();
          expect("punct", "(");
          skipNewlines();
          const variable = expect("ident");

          skipNewlines();
          expect("keyword", "in");
          skipNewlines();
          const iter = parseExpr(0, true);

          skipNewlines();
          expect("punct", ")");
          skipNewlines();
          const body = parseExpr(0, allowNewlineBeforeElse);

          return {
            type: "For",
            variable: variable.value,
            iter,
            body,
            start: tok.start,
            end: body.end,
          };
        }
        case "while": {
          next();
          skipNewlines();
          expect("punct", "(");
          skipNewlines();
          const cond = parseExpr(0, true);

          skipNewlines();
          expect("punct", ")");
          skipNewlines();
          const body = parseExpr(0, allowNewlineBeforeElse);

          return {
            type: "While",
            cond,
            body,
            start: tok.start,
            end: body.end,
          };
        }
        case "repeat": {
          next();
          skipNewlines();
          const body = parseExpr(0, allowNewlineBeforeElse);

          return { type: "Repeat", body, start: tok.start, end: body.end };
        }
        default:
          throw new ParseError(`Unexpected keyword ${tok.value}`, tok.start, tok.end);
      }
    }

    if (tok.kind === "number") {
      next();
      return {
        type: "Number",
        raw: tok.raw,
        value: parseRNumber(tok.raw),
        start: tok.start,
        end: tok.end,
      };
    }

    if (tok.kind === "string") {
      next();
      return {
        type: "String",
        raw: tok.raw,
        value: tok.value,
        start: tok.start,
        end: tok.end,
      };
    }

    if (tok.kind === "ident") {
      next();
      if (peek().kind === "op" && (peek().value === "::" || peek().value === ":::")) {
        next();
        const member = peek();

        if (
          member.kind !== "ident" &&
          member.kind !== "string" &&
          member.kind !== "keyword"
        ) {
          throw new ParseError(
            `Expected name after ::, found ${member.raw || "end of input"}`,
            member.start,
            member.end,
          );
        }
        next();
        return {
          type: "Namespace",
          pkg: tok.value,
          member: member.value,
          start: tok.start,
          end: member.end,
        };
      }

      return { type: "Ident", name: tok.value, start: tok.start, end: tok.end };
    }

    if (tok.kind === "punct" && tok.value === "(") {
      next();
      skipNewlines();
      const expr = parseExpr(0, true);

      skipNewlines();
      const close = expect("punct", ")");

      return { type: "Paren", expr, start: tok.start, end: close.end };
    }

    if (tok.kind === "punct" && tok.value === "{") {
      next();
      const body = parseBody(true);
      const close = expect("punct", "}");

      return { type: "Block", body, start: tok.start, end: close.end };
    }

    throw new ParseError(`Unexpected ${tok.raw || "end of input"}`, tok.start, tok.end);
  }

  function parsePostfix(allowNewlineBeforeElse: boolean): Expr {
    let expr = parsePrimary(allowNewlineBeforeElse);

    while (true) {
      const tok = peek();

      if (tok.kind === "punct" && tok.value === "(") {
        next();
        const args = parseCallArgs(")");
        const close = expect("punct", ")");

        expr = { type: "Call", callee: expr, args, start: expr.start, end: close.end };
        continue;
      }

      if (tok.kind === "punct" && tok.value === "[") {
        next();
        if (peek().kind === "punct" && peek().value === "[") {
          next();
          const args = parseCallArgs("]");

          expect("punct", "]");
          const close = expect("punct", "]");

          expr = { type: "Index", base: expr, args, start: expr.start, end: close.end };
        } else {
          const args = parseCallArgs("]");
          const close = expect("punct", "]");

          expr = { type: "Index", base: expr, args, start: expr.start, end: close.end };
        }
        continue;
      }

      if (tok.kind === "op" && (tok.value === "$" || tok.value === "@")) {
        next();
        skipNewlines();
        const field = peek();

        if (
          field.kind !== "ident" &&
          field.kind !== "string" &&
          field.kind !== "keyword"
        ) {
          throw new ParseError(
            `Expected name after ${tok.value}, found ${field.raw || "end of input"}`,
            field.start,
            field.end,
          );
        }
        next();
        expr = {
          type: "Member",
          base: expr,
          op: tok.value,
          field: field.value,
          start: expr.start,
          end: field.end,
        };
        continue;
      }

      break;
    }

    return expr;
  }

  function parseExpr(minBp: number, allowNewlineBeforeElse: boolean): Expr {
    let left = parsePostfix(allowNewlineBeforeElse);

    while (true) {
      const tok = peek();
      const info = precedence(tok);

      if (info === null || info.bp < minBp) {
        break;
      }
      next();
      skipNewlines();
      const nextMinBp = info.rightAssoc ? info.bp : info.bp + 1;
      const right = parseExpr(nextMinBp, allowNewlineBeforeElse);

      left = {
        type: "Binary",
        op: tok.value,
        left,
        right,
        start: left.start,
        end: right.end,
      };
    }

    return left;
  }

  return parseBody(false);
}

// --- Literal extraction & Forms ---

function literalJson(node: Expr | null | undefined): Schema.Json | undefined {
  if (node === null || node === undefined) {
    return undefined;
  }
  switch (node.type) {
    case "Paren":
      return literalJson(node.expr);
    case "Null":
      return null;
    case "Bool":
      return node.value;
    case "String":
      return node.value;
    case "Number":
      return Number.isFinite(node.value) && !node.raw.endsWith("i")
        ? node.value
        : undefined;
    case "Unary": {
      if (node.op !== "-" && node.op !== "+") {
        return undefined;
      }
      const inner = literalJson(node.arg);

      if (typeof inner !== "number") {
        return undefined;
      }
      return node.op === "-" ? -inner : inner;
    }
    case "Call": {
      if (node.callee.type !== "Ident") {
        return undefined;
      }
      if (node.callee.name === "c") {
        const items: Array<Schema.Json> = [];

        for (const arg of node.args) {
          if (arg.name !== null || arg.value === null) {
            return undefined;
          }
          const value = literalJson(arg.value);

          if (value === undefined) {
            return undefined;
          }
          items.push(value);
        }
        return items;
      }
      if (node.callee.name === "list") {
        if (node.args.length === 0) {
          return {};
        }
        const named = node.args.every((arg) => arg.name !== null);
        const positional = node.args.every((arg) => arg.name === null);

        if (named) {
          const entries: Array<[string, Schema.Json]> = [];

          for (const arg of node.args) {
            const value = literalJson(arg.value);

            if (arg.name === null || value === undefined) {
              return undefined;
            }
            entries.push([arg.name, value]);
          }
          return Object.fromEntries(entries);
        }
        if (positional) {
          const items: Array<Schema.Json> = [];

          for (const arg of node.args) {
            const value = literalJson(arg.value);

            if (value === undefined) {
              return undefined;
            }
            items.push(value);
          }
          return items;
        }
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function moriCall(node: Expr, method: string): ReadonlyArray<CallArg> | undefined {
  if (
    node.type !== "Call" ||
    node.callee.type !== "Member" ||
    node.callee.op !== "$" ||
    node.callee.base.type !== "Ident" ||
    node.callee.base.name !== "mori" ||
    node.callee.field !== method
  ) {
    return undefined;
  }

  return node.args;
}

function liveOf(name: string, args: ReadonlyArray<CallArg>): Live {
  const [first, ...rest] = args;

  if (first === undefined || first.name !== null || first.value === null) {
    return {
      kind: "live",
      name,
      problem: "mori$live takes a literal value as its first argument",
    };
  }
  const value = literalJson(first.value);

  if (value === undefined || value === null) {
    return {
      kind: "live",
      name,
      problem: "mori$live takes a literal value and its control",
    };
  }

  // Options can be passed as named args (min = 0, max = 1, step = 0.1) OR a single literal list(...)
  let options: Record<string, Schema.Json> = {};

  if (rest.length === 1 && rest[0]?.name === null) {
    const decoded = literalJson(rest[0].value);

    if (
      decoded === null ||
      decoded === undefined ||
      typeof decoded !== "object" ||
      Array.isArray(decoded)
    ) {
      return {
        kind: "live",
        name,
        problem: "The control of mori$live must be named arguments or a literal list",
      };
    }
    options = Object.fromEntries(Object.entries(decoded));
  } else if (rest.length > 0) {
    const entries: Array<[string, Schema.Json]> = [];

    for (const arg of rest) {
      const decoded = literalJson(arg.value);

      if (arg.name === null || decoded === undefined) {
        return {
          kind: "live",
          name,
          problem: "The control of mori$live must use literal named arguments",
        };
      }
      entries.push([arg.name, decoded]);
    }
    options = Object.fromEntries(entries);
  }

  let control: Bindings.Control;

  if (typeof value === "number") {
    const min = options["min"];
    const max = options["max"];
    const step = options["step"];

    if (
      typeof min !== "number" ||
      typeof max !== "number" ||
      typeof step !== "number" ||
      step <= 0 ||
      min > max
    ) {
      return {
        kind: "live",
        name,
        problem:
          "A numeric live value needs min, max, and step with min <= max and step > 0",
      };
    }
    control = { kind: "number", min, max, step };
  } else {
    if (Object.keys(options).length > 0) {
      return {
        kind: "live",
        name,
        problem: "Only a numeric live value takes a control",
      };
    }
    control =
      typeof value === "boolean"
        ? { kind: "boolean" }
        : typeof value === "string"
          ? { kind: "text" }
          : { kind: "json" };
  }

  return Bindings.accepts(control, value)
    ? { kind: "live", name, value, control, problem: null }
    : {
        kind: "live",
        name,
        problem: `${JSON.stringify(value)} is outside the control of ${name}`,
      };
}

function formOf(statements: ReadonlyArray<Expr>): Form | null {
  if (statements.length !== 1) {
    return null;
  }
  const statement = statements[0];

  if (statement === undefined) {
    return null;
  }

  // Export: mori$export(name)
  const exported = moriCall(statement, "export");

  if (
    exported !== undefined &&
    exported.length === 1 &&
    exported[0]?.name === null &&
    exported[0].value?.type === "Ident"
  ) {
    return { kind: "export", name: exported[0].value.name };
  }

  // Assignment: name <- mori$load(...) or name <- mori$live(...)
  if (
    statement.type === "Binary" &&
    (statement.op === "<-" || statement.op === "=") &&
    statement.left.type === "Ident"
  ) {
    const name = statement.left.name;
    const loaded = moriCall(statement.right, "load");

    if (loaded !== undefined && loaded.length === 1 && loaded[0]?.name === null) {
      const handle = literalJson(loaded[0].value);

      if (handle === null || typeof handle === "string") {
        return { kind: "load", name, handle };
      }
    }

    const live = moriCall(statement.right, "live");

    if (live !== undefined) {
      return liveOf(name, live);
    }
  }

  return null;
}

// --- Scope & dependency walk ---

interface Scope {
  readonly names: Set<string>;
  readonly parent: Scope | null;
}

const resolves = (scope: Scope | null, name: string): boolean => {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.names.has(name)) {
      return true;
    }
  }
  return false;
};

interface Walked {
  readonly defs: Map<string, readonly [number, number]>;
  readonly reads: Set<string>;
  readonly calls: Set<string>;
}

/** Calls whose arguments R keeps unevaluated, as `codetools` reads them. */
const quoting = new Set(["quote", "expression", "alist", "substitute"]);

/** The splices of a `bquote()` template, the only parts of it R evaluates. */
function splices(node: Expr): Array<Expr> {
  switch (node.type) {
    case "Call":
      if (
        node.callee.type === "Ident" &&
        (node.callee.name === "." || node.callee.name === "..")
      ) {
        return node.args.flatMap((arg) => (arg.value === null ? [] : [arg.value]));
      }
      return [node.callee, ...node.args.flatMap((arg) => arg.value ?? [])].flatMap(
        splices,
      );
    case "Index":
      return [node.base, ...node.args.flatMap((arg) => arg.value ?? [])].flatMap(
        splices,
      );
    case "Paren":
      return splices(node.expr);
    case "Unary":
      return splices(node.arg);
    case "Binary":
      return [...splices(node.left), ...splices(node.right)];
    case "Member":
      return splices(node.base);
    case "Block":
      return node.body.flatMap(splices);
    default:
      return [];
  }
}

function walk(statements: ReadonlyArray<Expr>): Walked {
  const defs = new Map<string, readonly [number, number]>();
  const reads = new Set<string>();
  const calls = new Set<string>();
  const top: Scope = { names: new Set(), parent: null };

  const declare = (
    scope: Scope,
    name: string,
    at: readonly [number, number],
    depth: number,
  ) => {
    scope.names.add(name);
    if (depth === 0 && !defs.has(name)) {
      defs.set(name, at);
    }
  };

  function visit(node: Expr, scope: Scope, depth: number): void {
    switch (node.type) {
      case "Ident":
        if (!resolves(scope, node.name)) {
          reads.add(node.name);
        }
        return;
      case "Number":
      case "String":
      case "Bool":
      case "Null":
      case "Na":
      case "Jump":
      case "Namespace":
        return;
      case "Paren":
        visit(node.expr, scope, depth);
        return;
      case "Unary":
        if (node.op !== "~") {
          visit(node.arg, scope, depth);
        }
        return;
      case "Member":
        visit(node.base, scope, depth);
        return;
      case "Binary": {
        if (node.op === "~") {
          return;
        }
        if (node.op === "<-" || node.op === "=") {
          visit(node.right, scope, depth);
          if (node.left.type === "Ident") {
            declare(scope, node.left.name, [node.left.start, node.left.end], depth);
          } else {
            visit(node.left, scope, depth);
          }
          return;
        }
        if (node.op === "->") {
          visit(node.left, scope, depth);
          if (node.right.type === "Ident") {
            declare(scope, node.right.name, [node.right.start, node.right.end], depth);
          } else {
            visit(node.right, scope, depth);
          }
          return;
        }
        if (node.op === "<<-" || node.op === "->>") {
          const target = node.op === "<<-" ? node.left : node.right;
          const rhs = node.op === "<<-" ? node.right : node.left;

          visit(rhs, scope, depth);
          if (target.type === "Ident") {
            if (depth === 0) {
              declare(scope, target.name, [target.start, target.end], 0);
            } else if (!resolves(scope, target.name)) {
              reads.add(target.name);
            }
          } else {
            visit(target, scope, depth);
          }
          return;
        }
        visit(node.left, scope, depth);
        visit(node.right, scope, depth);
        return;
      }
      case "Call": {
        if (node.callee.type === "Ident") {
          const name = node.callee.name;

          if (!resolves(scope, name)) {
            calls.add(name);
          }
          if (quoting.has(name)) {
            return;
          }
          if (name === "bquote") {
            const template = node.args.find(
              (arg) => arg.name === null || arg.name === "expr",
            );

            for (const arg of node.args) {
              if (arg.value !== null) {
                for (const part of arg === template
                  ? splices(arg.value)
                  : [arg.value]) {
                  visit(part, scope, depth);
                }
              }
            }
            return;
          }
        } else {
          visit(node.callee, scope, depth);
        }
        const isPkgAttach =
          node.callee.type === "Ident" &&
          (node.callee.name === "library" || node.callee.name === "require");

        for (let i = 0; i < node.args.length; i++) {
          const arg = node.args[i];

          if (arg === undefined || arg.value === null) {
            continue;
          }
          // `library(ggplot2)` and `require(dplyr)` quote their bare package name.
          if (
            isPkgAttach &&
            (i === 0 || arg.name === "package") &&
            arg.value.type === "Ident"
          ) {
            continue;
          }
          visit(arg.value, scope, depth);
        }
        return;
      }
      case "Index":
        visit(node.base, scope, depth);
        for (const arg of node.args) {
          if (arg.value !== null) {
            visit(arg.value, scope, depth);
          }
        }
        return;
      case "Block":
        for (const stmt of node.body) {
          visit(stmt, scope, depth);
        }
        return;
      case "Function": {
        const inner: Scope = { names: new Set(), parent: scope };

        for (const param of node.params) {
          if (param.defaultExpr !== null) {
            visit(param.defaultExpr, inner, depth + 1);
          }
          inner.names.add(param.name);
        }
        visit(node.body, inner, depth + 1);
        return;
      }
      case "If":
        visit(node.cond, scope, depth);
        visit(node.thenBranch, scope, depth);
        if (node.elseBranch !== null) {
          visit(node.elseBranch, scope, depth);
        }
        return;
      case "For": {
        visit(node.iter, scope, depth);
        const inner: Scope = { names: new Set([node.variable]), parent: scope };

        visit(node.body, inner, depth);
        return;
      }
      case "While":
        visit(node.cond, scope, depth);
        visit(node.body, scope, depth);
        return;
      case "Repeat":
        visit(node.body, scope, depth);
        return;
    }
  }

  for (const stmt of statements) {
    visit(stmt, top, 0);
  }

  return { defs, reads, calls };
}

/** Calls that only quiet the messages of the call inside them. */
const quieting = new Set([
  "suppressPackageStartupMessages",
  "suppressMessages",
  "invisible",
]);

/** The package a top-level `library(pkg)` or `require("pkg")` statement attaches. */
function attached(statement: Expr): Array<string> {
  if (statement.type !== "Call" || statement.callee.type !== "Ident") {
    return [];
  }
  const name = statement.callee.name;

  if (quieting.has(name)) {
    return statement.args.flatMap((arg) =>
      arg.value === null ? [] : attached(arg.value),
    );
  }
  if (name !== "library" && name !== "require") {
    return [];
  }
  const target =
    statement.args.find((arg) => arg.name === "package") ??
    statement.args.find((arg) => arg.name === null);
  const quoted = statement.args.some(
    (arg) =>
      arg.name === "character.only" && arg.value?.type === "Bool" && arg.value.value,
  );

  return target?.value?.type === "String" ||
    (target?.value?.type === "Ident" && !quoted)
    ? [target.value.type === "String" ? target.value.value : target.value.name]
    : [];
}

/** Parses one cell's definitions, reads, form, and syntax diagnostic. */
export function parseCell(code: string): Cell {
  let statements: Array<Expr>;

  try {
    statements = parseProgram(code);
  } catch (error) {
    const err =
      error instanceof ParseError
        ? makeError("syntax-error", error.message, range(code, error.start, error.end))
        : makeError("syntax-error", String(error), null);

    return {
      text: null,
      defs: [],
      reads: [],
      calls: [],
      attaches: [],
      sites: new Map(),
      error: err,
      form: null,
    };
  }

  const form = formOf(statements);

  if (form !== null) {
    const binds = form.kind !== "export";

    return {
      text: code,
      defs: binds && !isPrivate(form.name) ? [form.name] : [],
      reads: form.kind === "export" ? [form.name] : [],
      calls: [],
      attaches: [],
      sites: new Map(),
      error: null,
      form,
    };
  }

  const walked = walk(statements);
  const defs: Array<string> = [];
  const sites = new Map<string, Range>();

  for (const [name, at] of walked.defs) {
    if (!isPrivate(name)) {
      defs.push(name);
      sites.set(name, range(code, at[0], at[1]));
    }
  }

  const declared = new Set(walked.defs.keys());
  const reads = [...walked.reads].filter((name) => !declared.has(name));

  return {
    text: code,
    defs,
    reads,
    calls: [...walked.calls].filter(
      (name) => !declared.has(name) && !walked.reads.has(name),
    ),
    attaches: statements.flatMap(attached),
    sites,
    error: null,
    form: null,
  };
}

/** Finds strongly connected cell cycles (Tarjan's algorithm). */
function cycles(parents: ReadonlyMap<string, ReadonlyArray<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Array<string> = [];
  const active = new Set<string>();
  const found: Array<Array<string>> = [];

  const visit = (id: string) => {
    const at = index.size;

    index.set(id, at);
    low.set(id, at);
    stack.push(id);
    active.add(id);

    for (const parent of parents.get(id) ?? []) {
      if (!index.has(parent)) {
        visit(parent);
        low.set(id, Math.min(low.get(id) ?? at, low.get(parent) ?? at));
      } else if (active.has(parent)) {
        low.set(id, Math.min(low.get(id) ?? at, index.get(parent) ?? at));
      }
    }

    if (low.get(id) !== at) {
      return;
    }
    const members: Array<string> = [];

    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      members.push(member);
      if (member === id) {
        break;
      }
    }
    if (members.length > 1 || (parents.get(id) ?? []).includes(id)) {
      found.push(members);
    }
  };

  for (const id of parents.keys()) {
    if (!index.has(id)) {
      visit(id);
    }
  }

  return found;
}

/** Analyzes every cell of one document revision. */
export function analyze(
  document: Document.State,
  options: { readonly spool?: boolean | undefined } = {},
): Graph {
  const sources = new Map<string, Cell>();
  const owners = new Map<string, Array<Protocol.CellId>>();

  for (const cell of document.cells.values()) {
    const parsed = parseCell(cell.code);

    sources.set(cell.id, parsed);
    for (const name of parsed.defs) {
      owners.set(name, [...(owners.get(name) ?? []), cell.id]);
    }
  }

  const refs = new Map<string, Array<string>>();
  const parents = new Map<string, Array<Protocol.CellId>>();
  const diagnostics = new Map<string, Array<Diagnostic>>();

  // A value that crossed from another engine or a live input is data, so a call
  // never resolves to it.
  const callable = new Set(
    [...owners].flatMap(([name, definers]) =>
      definers.some((cellId) => {
        const kind = sources.get(cellId)?.form?.kind;

        return kind !== "load" && kind !== "live";
      })
        ? [name]
        : [],
    ),
  );

  for (const { id } of document.cells.values()) {
    const parsed = sources.get(id);
    const names = [
      ...(parsed?.reads ?? []).filter(
        (name) => !isPrivate(name) && (owners.has(name) || !provided.has(name)),
      ),
      ...(parsed?.calls ?? []).filter((name) => !isPrivate(name) && callable.has(name)),
    ];
    const from = new Set(names.flatMap((name) => owners.get(name) ?? []));

    from.delete(id);
    refs.set(id, names);
    parents.set(id, [...from]);
    diagnostics.set(id, [
      ...(parsed?.error ? [parsed.error] : []),
      ...(parsed?.form?.kind === "live" && parsed.form.problem !== null
        ? [makeError("invalid-live-value", parsed.form.problem, null)]
        : []),
      ...(parsed?.form && parsed.form.kind !== "live" && options.spool !== true
        ? [
            makeError(
              "spool-unavailable",
              "This host has no spool, so mori$load and mori$export cannot run here",
              null,
            ),
          ]
        : []),
    ]);
  }

  for (const [name, definers] of owners) {
    if (definers.length < 2) {
      continue;
    }
    const related = definers.map((cellId) => ({
      cell_id: cellId,
      range: sources.get(cellId)?.sites.get(name) ?? null,
      message: "Defines " + name,
    }));

    for (const cellId of definers) {
      diagnostics
        .get(cellId)
        ?.push(
          makeError(
            "multiple-definitions",
            "Multiple cells define " + name,
            sources.get(cellId)?.sites.get(name) ?? null,
            related,
          ),
        );
    }
  }

  const order = [...document.cells.values()].map((cell) => cell.id);

  for (const found of cycles(parents)) {
    const members = order.filter((id) => found.includes(id));
    const related = members.flatMap((child) =>
      members.flatMap((parent) => {
        if (!(parents.get(child) ?? []).includes(parent)) {
          return [];
        }
        const through = (refs.get(child) ?? []).filter((name) =>
          (owners.get(name) ?? []).includes(parent),
        );

        return [
          {
            cell_id: child,
            range: null,
            message: "Depends on " + parent + " through " + through.join(", "),
          },
        ];
      }),
    );

    for (const member of members) {
      diagnostics
        .get(member)
        ?.push(
          makeError(
            "cycle-dependencies",
            "These cells depend on each other",
            null,
            related,
          ),
        );
    }
  }

  const cells: Record<string, Protocol.CellAnalysis> = {};

  for (const id of sources.keys()) {
    cells[id] = {
      defs: sources.get(id)?.defs ?? [],
      refs: refs.get(id) ?? [],
      parents: parents.get(id) ?? [],
      diagnostics: diagnostics.get(id) ?? [],
    };
  }

  return { cells, sources };
}

/** The first error diagnostic on a cell, which keeps it from running. */
export const blocking = (analysis: Protocol.CellAnalysis | undefined) =>
  analysis?.diagnostics.find((diagnostic) => diagnostic.severity === "error");

/** Orders cells so each comes after its parents, breaking ties by document order. */
export function topological(
  graph: Graph,
  selected: ReadonlySet<string>,
  order: ReadonlyArray<string>,
): Array<string> {
  const sorted: Array<string> = [];
  const seen = new Set<string>();

  const visit = (id: string) => {
    if (seen.has(id) || !selected.has(id)) {
      return;
    }
    seen.add(id);
    for (const parent of graph.cells[id]?.parents ?? []) {
      visit(parent);
    }
    sorted.push(id);
  };

  for (const id of order) {
    visit(id);
  }

  return sorted;
}

/** The cells that read, directly or not, from any of `roots`. */
export function descendants(graph: Graph, roots: Iterable<string>): Set<string> {
  const children = new Map<string, Array<string>>();

  for (const [id, cell] of Object.entries(graph.cells)) {
    for (const parent of cell.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), id]);
    }
  }
  const found = new Set<string>();
  const queue = [...roots];

  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const child of children.get(id) ?? []) {
      if (!found.has(child)) {
        found.add(child);
        queue.push(child);
      }
    }
  }

  return found;
}

function parameterLiteral(code: string, node: Expr): Syntax.Literal | undefined {
  const value = literalJson(node);
  const written = code.slice(node.start, node.end);

  if (typeof value === "boolean") {
    return { kind: "boolean", value, spelling: ["FALSE", "TRUE"] };
  }
  if (
    typeof value === "string" &&
    node.type === "String" &&
    (written.startsWith('"') || written.startsWith("'"))
  ) {
    return { kind: "text", value, quote: written.startsWith("'") ? "'" : '"' };
  }
  if (typeof value === "number" && (node.type === "Number" || node.type === "Unary")) {
    const integer = /^-?\s*0[xX]/.test(written)
      ? !/[.pP]/.test(written)
      : !/[.eE]/.test(written);

    return !integer || Number.isSafeInteger(value)
      ? { kind: "number", value, integer }
      : undefined;
  }

  return undefined;
}

/**
 * Describes an R cell for clients: `"r"`, with a parameter for each literal of a cell
 * whose every statement assigns a scalar number, string, or boolean literal to a name.
 */
export function describe(code: string): Syntax.Description {
  const description: Syntax.Description = {
    language: "r",
    parameters: [],
    sql: null,
    manual: false,
  };
  let statements: Array<Expr>;

  try {
    statements = parseProgram(code);
  } catch {
    return description;
  }
  if (statements.length === 0) {
    return description;
  }
  const parameters: Array<Syntax.Parameter> = [];
  const names = new Set<string>();

  for (const stmt of statements) {
    if (
      stmt.type !== "Binary" ||
      (stmt.op !== "<-" && stmt.op !== "=") ||
      stmt.left.type !== "Ident" ||
      isPrivate(stmt.left.name) ||
      names.has(stmt.left.name)
    ) {
      return description;
    }
    const literal = parameterLiteral(code, stmt.right);

    if (literal === undefined) {
      return description;
    }
    names.add(stmt.left.name);
    parameters.push({
      name: stmt.left.name,
      range: Syntax.range(code, stmt.right.start, stmt.right.end),
      literal,
    });
  }

  return { ...description, parameters };
}
