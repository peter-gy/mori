/**
 * Reads one Mojo cell on its own: top-level statements, defined names, free reads,
 * live bindings, import forms, and unclosed strings or brackets.
 *
 * The reader keeps no table of standard library builtins and leaves syntax and type
 * checking to the Mojo compiler. It records interior lines of multi-line strings so
 * code generation never indents string contents.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import * as Bindings from "@mori/protocol/Bindings";
import * as Syntax from "@mori/protocol/Syntax";
import type { Schema } from "effect";

/** Top-level statement kind used by code generation. */
export type StatementKind =
  | "import"
  | "struct"
  | "trait"
  | "comptime"
  | "def"
  | "var"
  | "ref"
  | "live"
  | "load"
  | "stmt";

/** One top-level statement in a Mojo cell. */
export interface Statement {
  readonly kind: StatementKind;
  readonly name: string | null;
  readonly names: ReadonlyArray<string>;
  readonly startLine: number;
  /** Where `code` begins in its first line, which is past 0 after a `;`. */
  readonly startCol: number;
  readonly endLine: number;
  readonly code: string;
  readonly reads: ReadonlyArray<string>;
  /** 0-based cell lines inside a multi-line string literal that codegen must not indent. */
  readonly rawLines: ReadonlySet<number>;
  /** Explicit type argument on `mori.load[T]("...")`, when written. */
  readonly loadType?: string | undefined;
}

/** One parsed Mojo cell's static bindings, reads, statements, forms, and error. */
export interface Cell extends Cells.Cell {
  readonly defs: ReadonlyArray<string>;
  readonly varDefs: ReadonlyArray<string>;
  readonly declDefs: ReadonlyArray<string>;
  readonly reads: ReadonlyArray<string>;
  readonly sites: ReadonlyMap<string, Graph.Range>;
  readonly statements: ReadonlyArray<Statement>;
  readonly hasWildcardImport: boolean;
  readonly error: Graph.Diagnostic | null;
  readonly form: Graph.Form | null;
  readonly lives: ReadonlyArray<Graph.Declared>;
  /**
   * What the names in the code refer to, by their offset, where that is something outside
   * of the cell or an argument of the function around them.
   */
  readonly uses: ReadonlyMap<number, "outside" | "argument">;
}

/** The type that a `mori.load[T](...)` cell names, or undefined when its value decides. */
export const loadTypeOf = ({ statements }: Cell): string | undefined =>
  statements.find(({ kind }) => kind === "load")?.loadType;

interface Token {
  readonly kind: "ident" | "num" | "str" | "op" | "nl" | "indent" | "dedent";
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly endLine: number;
  readonly endCol: number;
}

type Scopes = ReadonlyArray<ReadonlySet<string>>;

/** The names that code reads from outside of it, and the places where it does. */
class Reads extends Set<string> {
  /** The names read from outside, by their offset. */
  readonly outer = new Map<number, string>();
  /** The offsets of the arguments of functions, wherever their code uses them. */
  readonly parameters = new Set<number>();
  /** The scopes that hold the arguments of a function. */
  readonly signatures = new Set<ReadonlySet<string>>();
}
type Tokens = ReadonlyArray<Token>;

const words = (s: string) => new Set(s.split(" "));
const KEYWORDS = words(
  "False None True and as assert async await break case class comptime continue def del elif else except finally fn for from global if imm import in is lambda let match mut nonlocal not or pass raise raises ref return struct trait try var while with yield Self self alias __mlir_op __mlir_attr __mlir_type",
);
const PARAM_MODS = words("var mut imm read out deinit owned borrowed inout ref");
const HEADER_KWS = words(
  "abi capturing escaping thin unified where read out deinit owned borrowed inout",
);
const CTRL_BLOCKS = words("if for while with try match");
const COMPOUND = words(
  "def fn struct trait if elif else for while with try except finally match case",
);
const CONT_KWS = words("elif else except finally");
const TRANSFER_FOLLOW = words(", ) ] } . : ;");
const PAIRS = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const CLOSERS = words(") ] }");
const TOP_STARTER = /^(?:def|fn|struct|trait|import|from|comptime|var|ref|class)\b/;
const SKIP_RE = /(?:[ \t\r]+|#[^\n]*|\\(?:\r?\n))+/y;
const INDENT_RE = /[ \t]*/y;
const TOKEN_RE =
  /(?<num>0[xXoObB][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9_]+)?|\.[0-9_]+(?:[eE][+-]?[0-9_]+)?)|(?<ident>[A-Za-z_][A-Za-z0-9_]*)|(?<op>->|==|!=|<=|>=|\+=|-=|\*=|\/=|\/\/=|%=|\*\*=|&=|\|=|\^=|<<=|>>=|:=|\/\/|\*\*|<<|>>|\.\.\.|.)/y;

/** Whether `name` is a valid public Mojo identifier for an imported or bound variable. */
export function isName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && !KEYWORDS.has(name);
}

const rangeOf = (t: Token): Graph.Range => ({
  start: { line: t.line, character: t.col },
  end: { line: t.endLine, character: t.endCol },
});

/** An error in a call of `mori.live` or `mori.load`, which the compiler does not know. */
const misuse = (message: string, first: Token, last: Token): Graph.Diagnostic => ({
  source: "mojo",
  kind: "invalid-call",
  severity: "error",
  message,
  range: { start: rangeOf(first).start, end: rangeOf(last).end },
  related: [],
});

const syntaxError = (line: number, col: number, message: string): Graph.Diagnostic => ({
  source: "mojo",
  kind: "syntax-error",
  severity: "error",
  message,
  range: { start: { line, character: col }, end: { line, character: col + 1 } },
  related: [],
});

/** Lexes Mojo code, tracking multi-line string interiors, backticks, and t-strings. */
function scan(code: string) {
  const tokens: Array<Token> = [];
  const rawLines = new Set<number>();
  const indents = [0];
  const open: Array<{ ch: string; line: number; col: number }> = [];
  const tstack: Array<{ q: string; triple: boolean; raw: boolean; depth: number }> = [];
  let error: Graph.Diagnostic | null = null;
  let i = 0;
  let line = 0;
  let col = 0;
  let atStart = true;

  const fail = (l: number, c: number, msg: string) => {
    error ??= syntaxError(l, c, msg);
  };
  const push = (k: Token["kind"], text: string, s: number, sl: number, sc: number) =>
    tokens.push({
      kind: k,
      text,
      start: s,
      end: i,
      line: sl,
      col: sc,
      endLine: line,
      endCol: col,
    });
  const step = (n = 1) => {
    const stop = Math.min(code.length, i + n);
    while (i < stop) {
      if (code[i++] === "\n") {
        line++;
        col = 0;
      } else {
        col++;
      }
    }
  };
  const scanStr = (
    q: string,
    triple: boolean,
    raw: boolean,
    isT: boolean,
    s: number,
    sl: number,
    sc: number,
  ) => {
    const delim = triple ? q + q + q : q;
    while (i < code.length) {
      const ch = code[i] ?? "";
      if (!raw && ch === "\\") {
        step(1);
        const crlf = code[i] === "\r" && code[i + 1] === "\n";
        if (triple && (code[i] === "\n" || crlf)) {
          rawLines.add(line + 1);
        }
        step(crlf ? 2 : 1);
      } else if (triple ? code.startsWith(delim, i) : ch === q) {
        step(delim.length);
        push("str", code.slice(s, i), s, sl, sc);
        return;
      } else if (!triple && ch === "\n") {
        fail(sl, sc, "Unterminated string literal");
        return;
      } else if (isT && (ch === "{" || ch === "}") && code[i + 1] === ch) {
        step(2);
      } else if (isT && ch === "{") {
        step(1);
        tstack.push({ q, triple, raw, depth: 0 });
        open.push({ ch: "{", line, col });
        return;
      } else {
        if (ch === "\n" && triple) {
          rawLines.add(line + 1);
        }
        step(1);
      }
    }
    fail(sl, sc, "Unterminated string literal");
  };

  while (i < code.length) {
    if (atStart && open.length === 0 && tstack.length === 0) {
      INDENT_RE.lastIndex = i;
      const ws = INDENT_RE.exec(code)?.[0] ?? "";
      let spaces = 0;
      for (const c of ws) {
        spaces += c === "\t" ? 4 : 1;
      }
      step(ws.length + (code[i + ws.length] === "\r" ? 1 : 0));
      if (i >= code.length) {
        break;
      }
      if (code[i] === "\n" || code[i] === "#") {
        const nl = code.indexOf("\n", i);
        step((nl < 0 ? code.length : nl + 1) - i);
        continue;
      }
      atStart = false;
      if (spaces > (indents.at(-1) ?? 0)) {
        indents.push(spaces);
        push("indent", "", i, line, col);
      } else {
        while (indents.length > 1 && spaces < (indents.at(-1) ?? 0)) {
          indents.pop();
          push("dedent", "", i, line, col);
        }
      }
    }
    SKIP_RE.lastIndex = i;
    const skipped = SKIP_RE.exec(code)?.[0];
    if (skipped) {
      step(skipped.length);
      continue;
    }
    const ch = code[i];
    if (ch === undefined) {
      break;
    }
    const [start, sl, sc] = [i, line, col];
    if (ch === "\n") {
      step(1);
      if (open.length === 0 && tstack.length === 0) {
        if (tokens.length > 0 && tokens.at(-1)?.kind !== "nl") {
          push("nl", "\n", start, sl, sc);
        }
        atStart = true;
      } else if (
        open.length > 0 &&
        tstack.length === 0 &&
        TOP_STARTER.test(code.slice(i))
      ) {
        // Recover when a column-0 declaration starts while an earlier bracket was left open.
        if (open[0]) {
          fail(open[0].line, open[0].col, `Unclosed '${open[0].ch}'`);
        }
        open.length = 0;
        push("nl", "\n", start, sl, sc);
        atStart = true;
      }
      continue;
    }
    const topT = tstack.at(-1);
    if (topT && topT.depth === 0 && ch === "}") {
      step(1);
      tstack.pop();
      open.pop();
      scanStr(topT.q, topT.triple, topT.raw, true, start, sl, sc);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = code.startsWith(ch + ch + ch, i);
      step(triple ? 3 : 1);
      scanStr(ch, triple, false, false, start, sl, sc);
      continue;
    }
    if (ch === "`") {
      step(1);
      const body = i;
      const close = code.indexOf("`", i);
      const nl = code.indexOf("\n", i);
      if (close >= 0 && (nl < 0 || close < nl)) {
        step(close - i + 1);
        push("ident", code.slice(body, close), start, sl, sc);
      } else {
        step((nl < 0 ? code.length : nl) - i);
        fail(sl, sc, "Unterminated backtick identifier");
        push("ident", code.slice(body, i), start, sl, sc);
      }
      continue;
    }
    TOKEN_RE.lastIndex = i;
    const m = TOKEN_RE.exec(code);
    const text = m?.[0] ?? ch;
    step(text.length);
    if (m?.groups?.ident !== undefined) {
      const q = code[i];
      if ((q === '"' || q === "'") && /^[rRbBfFtTuU]{1,2}$/.test(text)) {
        const low = text.toLowerCase();
        const triple = code.startsWith(q + q + q, i);
        step(triple ? 3 : 1);
        scanStr(
          q,
          triple,
          low.includes("r"),
          low.includes("t") || low.includes("f"),
          start,
          sl,
          sc,
        );
      } else {
        push("ident", text, start, sl, sc);
      }
    } else if (m?.groups?.num !== undefined) {
      push("num", text, start, sl, sc);
    } else {
      if (PAIRS.has(text)) {
        open.push({ ch: text, line: sl, col: sc });
        if (text === "{" && topT) {
          topT.depth++;
        }
      } else if (CLOSERS.has(text)) {
        if (text === "}" && topT && topT.depth > 0) {
          topT.depth--;
        }
        const last = open.pop();
        if (!last || PAIRS.get(last.ch) !== text) {
          fail(sl, sc, `Unmatched '${text}'`);
        }
      }
      push("op", text, start, sl, sc);
    }
  }
  if (open[0]) {
    fail(open[0].line, open[0].col, `Unclosed '${open[0].ch}'`);
  }
  while (indents.length > 1) {
    indents.pop();
    push("dedent", "", i, line, col);
  }
  return { tokens, rawLines, error };
}

function findClose(tokens: Tokens, start: number, limit = tokens.length): number {
  const open = tokens[start]?.text ?? "";
  const close = PAIRS.get(open);
  if (!close) {
    return start;
  }
  for (let i = start, depth = 0; i < limit; i++) {
    if (tokens[i]?.kind === "op") {
      if (tokens[i]?.text === open) {
        depth++;
      } else if (tokens[i]?.text === close && --depth === 0) {
        return i;
      }
    }
  }
  return limit;
}

function findDedent(tokens: Tokens, start: number, limit = tokens.length): number {
  for (let i = start, depth = 0; i < limit; i++) {
    if (tokens[i]?.kind === "indent") {
      depth++;
    } else if (tokens[i]?.kind === "dedent" && --depth === 0) {
      return i;
    }
  }
  return limit;
}

function lineEnd(tokens: Tokens, start: number, limit = tokens.length): number {
  let k = start;
  while (k < limit && tokens[k]?.kind !== "nl") {
    k++;
  }
  return k;
}

function find0(
  tokens: Tokens,
  start: number,
  end: number,
  kind: Token["kind"],
  text: string,
): number {
  for (let i = start, depth = 0; i < end; i++) {
    const tok = tokens[i];
    if (!tok) {
      break;
    }
    if (tok.kind === "op" && PAIRS.has(tok.text)) {
      depth++;
    } else if (tok.kind === "op" && CLOSERS.has(tok.text)) {
      depth--;
    } else if (depth === 0 && tok.kind === kind && tok.text === text) {
      return i;
    }
  }
  return -1;
}

function simpleEnd(tokens: Tokens, start: number, limit = tokens.length): number {
  const nl = lineEnd(tokens, start, limit);
  const semi = find0(tokens, start, nl, "op", ";");
  return semi >= 0 ? semi : nl;
}

function commas(tokens: Tokens, start: number, end: number) {
  const parts: Array<{ readonly start: number; readonly end: number }> = [];
  for (let cur = start; cur < end;) {
    const c = find0(tokens, cur, end, "op", ",");
    const stop = c >= 0 ? c : end;
    if (stop > cur) {
      parts.push({ start: cur, end: stop });
    }
    cur = stop + 1;
  }
  return parts;
}

function assignParts(tokens: Tokens, start: number, end: number) {
  const eqPos = find0(tokens, start, end, "op", "=");
  const lim = eqPos >= 0 ? eqPos : end;
  const colonPos = find0(tokens, start, lim, "op", ":");
  return { colonPos, eqPos, targetEnd: colonPos >= 0 ? colonPos : lim };
}

function collectTargets(
  tokens: Tokens,
  start: number,
  end: number,
  out: Set<string>,
  sites?: Map<string, Graph.Range>,
) {
  for (let i = start; i < end; i++) {
    const tok = tokens[i];
    if (!tok) {
      break;
    }
    if (tok.kind === "op" && PAIRS.has(tok.text)) {
      const c = findClose(tokens, i, end);
      collectTargets(tokens, i + 1, c, out, sites);
      i = c;
    } else if (
      tok.kind === "ident" &&
      !KEYWORDS.has(tok.text) &&
      tok.text !== "_" &&
      tokens[i - 1]?.text !== "." &&
      tokens[i + 1]?.text !== "." &&
      tokens[i + 1]?.text !== "["
    ) {
      out.add(tok.text);
      if (sites && !tok.text.startsWith("_") && !sites.has(tok.text)) {
        sites.set(tok.text, rangeOf(tok));
      }
    }
  }
}

function extractImports(tokens: Tokens, start: number, end: number) {
  const names: Array<string> = [];
  let wildcard = false;
  if (tokens[start]?.text === "import") {
    for (const p of commas(tokens, start + 1, end)) {
      const asPos = find0(tokens, p.start, p.end, "ident", "as");
      const nm =
        asPos >= 0
          ? tokens[asPos + 1]?.text
          : tokens[p.start]?.kind === "ident"
            ? tokens[p.start]?.text
            : undefined;
      if (nm) {
        names.push(nm);
      }
    }
  } else if (tokens[start]?.text === "from") {
    let k = start + 1;
    while (k < end && tokens[k]?.text !== "import") {
      k++;
    }
    for (k++; k < end; k++) {
      const tok = tokens[k];
      if (tok?.kind === "op" && tok.text === "*") {
        wildcard = true;
      } else if (tok?.kind === "ident") {
        const alias = tokens[k + 1]?.text === "as" && tokens[k + 2]?.kind === "ident";
        names.push(alias ? (tokens[k + 2]?.text ?? tok.text) : tok.text);
        if (alias) {
          k += 2;
        }
      }
    }
  }
  return { names, wildcard };
}

function parseParams(
  tokens: Tokens,
  start: number,
  end: number,
  local: Set<string>,
  reads: Reads,
  scopes: Scopes,
) {
  for (const part of commas(tokens, start + 1, end)) {
    let i = part.start;
    while (i < part.end) {
      const tok = tokens[i];
      if (
        tok?.kind === "op" &&
        (tok.text === "/" || tok.text === "//" || tok.text === "*" || tok.text === "**")
      ) {
        i++;
      } else if (tok?.kind === "ident" && PARAM_MODS.has(tok.text)) {
        if (tok.text === "ref" && tokens[i + 1]?.text === "[") {
          const c = findClose(tokens, i + 1, part.end);
          collectReads(tokens, i + 2, c, [...scopes, local], reads);
          i = c + 1;
        } else {
          i++;
        }
      } else {
        break;
      }
    }
    const nameTok = tokens[i];
    const inner = [...scopes, local];
    if (nameTok?.kind === "ident" && !KEYWORDS.has(nameTok.text)) {
      const { colonPos, eqPos } = assignParts(tokens, i + 1, part.end);
      if (colonPos >= 0) {
        collectReads(tokens, colonPos + 1, eqPos >= 0 ? eqPos : part.end, inner, reads);
      }
      if (eqPos >= 0) {
        collectReads(tokens, eqPos + 1, part.end, inner, reads);
      }
      local.add(nameTok.text);
    } else if (i < part.end) {
      collectReads(tokens, i, part.end, inner, reads);
    }
  }
}

function collectReads(
  tokens: Tokens,
  start: number,
  end: number,
  scopes: Scopes,
  reads: Reads,
) {
  for (let i = start; i < end; i++) {
    const tok = tokens[i];
    if (!tok) {
      break;
    }
    if (tok.kind === "op" && PAIRS.has(tok.text)) {
      const c = findClose(tokens, i, end);
      const firstFor = find0(tokens, i + 1, c, "ident", "for");
      if (firstFor >= 0) {
        const comp = new Set<string>();
        const clauses: Array<{ start: number; iter: number }> = [];
        for (
          let f = firstFor;
          f >= 0;
          f = find0(tokens, clauses.at(-1)?.iter ?? f + 1, c, "ident", "for")
        ) {
          const inPos = find0(tokens, f + 1, c, "ident", "in");
          if (inPos < 0) {
            break;
          }
          collectTargets(tokens, f + 1, inPos, comp);
          clauses.push({ start: f, iter: inPos + 1 });
        }
        const inner = [...scopes, comp];
        collectReads(tokens, i + 1, firstFor, inner, reads);
        clauses.forEach((cur, idx) => {
          const stop = clauses[idx + 1]?.start ?? c;
          const ifPos = find0(tokens, cur.iter, stop, "ident", "if");
          collectReads(
            tokens,
            cur.iter,
            ifPos >= 0 ? ifPos : stop,
            idx === 0 ? scopes : inner,
            reads,
          );
          if (ifPos >= 0) {
            collectReads(tokens, ifPos + 1, stop, inner, reads);
          }
        });
      } else if (tok.text === "(" || tok.text === "[") {
        for (const arg of commas(tokens, i + 1, c)) {
          const s =
            tokens[arg.start]?.kind === "ident" && tokens[arg.start + 1]?.text === "="
              ? arg.start + 2
              : arg.start;
          collectReads(tokens, s, arg.end, scopes, reads);
        }
      } else {
        collectReads(tokens, i + 1, c, scopes, reads);
      }
      i = c;
    } else if (tok.kind === "ident" && tok.text === "lambda") {
      const lam = new Set<string>();
      const inner = [...scopes, lam];
      let k = i + 1;
      if (tokens[k]?.text === "{") {
        const c = findClose(tokens, k, end);
        collectReads(tokens, k + 1, c, [...scopes, HEADER_KWS], reads);
        k = c + 1;
      }
      if (tokens[k]?.text === "[") {
        const c = findClose(tokens, k, end);
        parseParams(tokens, k, c, lam, reads, scopes);
        k = c + 1;
      }
      const colon = find0(tokens, k, end, "op", ":");
      const hEnd = colon >= 0 ? colon : end;
      if (tokens[k]?.text === "(") {
        const c = findClose(tokens, k, hEnd);
        parseParams(tokens, k, c, lam, reads, inner);
        collectReads(tokens, c + 1, hEnd, [...inner, HEADER_KWS], reads);
      } else {
        collectTargets(tokens, k, hEnd, lam);
      }
      collectReads(tokens, hEnd + 1, end, inner, reads);
      return;
    } else if (
      tok.kind === "ident" &&
      !KEYWORDS.has(tok.text) &&
      tok.text !== "_" &&
      tokens[i - 1]?.text !== "."
    ) {
      const scope = scopes.findLast((names) => names.has(tok.text));

      if (scope === undefined) {
        reads.add(tok.text);
        reads.outer.set(tok.start, tok.text);
      } else if (reads.signatures.has(scope)) {
        reads.parameters.add(tok.start);
      }
    }
  }
}

function walkBlock(
  tokens: Tokens,
  start: number,
  end: number,
  scopes: Scopes,
  reads: Reads,
  inStruct = false,
) {
  const local = new Set<string>();
  const all = [...scopes, local];
  const suite = (
    hStart: number,
    nl: number,
    childScopes: Scopes,
    childStruct = false,
  ) => {
    const colon = find0(tokens, hStart, nl, "op", ":");
    if (colon >= 0 && colon + 1 < nl) {
      walkBlock(tokens, colon + 1, nl, childScopes, reads, childStruct);
      return nl + 1;
    }
    const pos = nl + 1;
    if (pos < end && tokens[pos]?.kind === "indent") {
      const ded = findDedent(tokens, pos, end);
      walkBlock(tokens, pos + 1, ded, childScopes, reads, childStruct);
      return ded + 1;
    }
    return pos;
  };
  for (let i = start; i < end;) {
    const tok = tokens[i];
    if (
      !tok ||
      tok.kind === "nl" ||
      tok.kind === "indent" ||
      tok.kind === "dedent" ||
      (tok.kind === "op" && tok.text === ";")
    ) {
      i++;
      continue;
    }
    const isComp = tok.kind === "ident" && COMPOUND.has(tok.text);
    const le = isComp ? lineEnd(tokens, i, end) : simpleEnd(tokens, i, end);
    if (tok.kind === "op" && tok.text === "@") {
      collectReads(tokens, i + 1, le, all, reads);
      i = le + 1;
    } else if (tok.kind === "ident" && (tok.text === "import" || tok.text === "from")) {
      extractImports(tokens, i, le).names.forEach((n) => local.add(n));
      i = le + 1;
    } else if (
      tok.kind === "ident" &&
      (tok.text === "def" ||
        tok.text === "fn" ||
        tok.text === "struct" ||
        tok.text === "trait")
    ) {
      const isType = tok.text === "struct" || tok.text === "trait";
      const nm = tokens[i + 1]?.kind === "ident" ? tokens[i + 1]?.text : undefined;
      if (nm && (isType || !inStruct)) {
        local.add(nm);
      }
      const inner = new Set<string>();
      const signature = new Set<string>();
      let k = i + 2;
      reads.signatures.add(signature);
      if (k < le && tokens[k]?.text === "[") {
        const c = findClose(tokens, k, le);
        parseParams(tokens, k, c, inner, reads, all);
        k = c + 1;
      }
      if (!isType && k < le && tokens[k]?.text === "(") {
        const c = findClose(tokens, k, le);
        parseParams(tokens, k, c, signature, reads, [...all, inner]);
        k = c + 1;
      }
      const colon = find0(tokens, k, le, "op", ":");
      collectReads(
        tokens,
        k,
        colon >= 0 ? colon : le,
        [...all, inner, signature, HEADER_KWS],
        reads,
      );
      i = suite(k, le, [...all, inner, signature], isType);
    } else if (
      tok.kind === "ident" &&
      (tok.text === "comptime" || tok.text === "alias")
    ) {
      const next = tokens[i + 1];
      if (
        tok.text === "comptime" &&
        next?.kind === "ident" &&
        (next.text === "for" || next.text === "if" || next.text === "assert")
      ) {
        i++;
      } else {
        const cScope = new Set<string>();
        let k = i + 2;
        if (k < le && tokens[k]?.text === "[") {
          const c = findClose(tokens, k, le);
          parseParams(tokens, k, c, cScope, reads, all);
          k = c + 1;
        }
        collectReads(tokens, k, le, [...all, cScope], reads);
        if (next?.kind === "ident") {
          local.add(next.text);
        }
        i = le + 1;
      }
    } else if (
      tok.kind === "ident" &&
      (tok.text === "var" || tok.text === "let" || tok.text === "ref")
    ) {
      let k = i + 1;
      if (tok.text === "ref" && tokens[k]?.text === "[") {
        const c = findClose(tokens, k, le);
        collectReads(tokens, k + 1, c, all, reads);
        k = c + 1;
      }
      const { colonPos, eqPos, targetEnd } = assignParts(tokens, k, le);
      if (colonPos >= 0) {
        collectReads(tokens, colonPos + 1, eqPos >= 0 ? eqPos : le, all, reads);
      }
      if (eqPos >= 0) {
        collectReads(tokens, eqPos + 1, le, all, reads);
      }
      if (!inStruct) {
        collectTargets(tokens, k, targetEnd, local);
      }
      i = le + 1;
    } else if (tok.kind === "ident" && tok.text === "for") {
      const colon = find0(tokens, i + 1, le, "op", ":");
      const hEnd = colon >= 0 ? colon : le;
      const inPos = find0(tokens, i + 1, hEnd, "ident", "in");
      const loop = new Set<string>();
      if (inPos >= 0) {
        collectTargets(tokens, i + 1, inPos, loop);
        collectReads(tokens, inPos + 1, hEnd, all, reads);
      } else {
        collectReads(tokens, i + 1, hEnd, all, reads);
      }
      i = suite(i + 1, le, [...all, loop]);
    } else if (tok.kind === "ident" && (tok.text === "with" || tok.text === "except")) {
      const bScope = new Set<string>();
      const colon = find0(tokens, i + 1, le, "op", ":");
      const hEnd = colon >= 0 ? colon : le;
      if (tok.text === "except" && tokens[i + 1]?.kind === "ident" && i + 2 === hEnd) {
        bScope.add(tokens[i + 1]?.text ?? "");
      } else {
        for (const seg of commas(tokens, i + 1, hEnd)) {
          const asPos = find0(tokens, seg.start, seg.end, "ident", "as");
          collectReads(
            tokens,
            seg.start,
            asPos >= 0 ? asPos : seg.end,
            [...all, bScope],
            reads,
          );
          if (asPos >= 0) {
            collectTargets(tokens, asPos + 1, seg.end, bScope);
          }
        }
      }
      i = suite(i + 1, le, [...all, bScope]);
    } else if (isComp) {
      const colon = find0(tokens, i + 1, le, "op", ":");
      collectReads(tokens, i, colon >= 0 ? colon : le, all, reads);
      i = suite(i + 1, le, all);
    } else {
      collectReads(tokens, i, le, all, reads);
      i = le + 1;
    }
  }
}

function parseStr(
  text: string,
): { readonly value: string; readonly quote: '"' | "'" } | undefined {
  const quote = text[0];
  if (
    text.startsWith('"""') ||
    text.startsWith("'''") ||
    (quote !== '"' && quote !== "'")
  ) {
    return undefined;
  }
  try {
    const json =
      quote === '"'
        ? text
        : `"${text
            .slice(1, -1)
            .replaceAll(String.raw`\'`, "'")
            .replaceAll('"', String.raw`\"`)}"`;
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "string" ? { value: parsed, quote } : undefined;
  } catch {
    return undefined;
  }
}

function parseLiteral(
  tokens: Tokens,
  start: number,
  end: number,
): Schema.Json | undefined {
  let sign = 1;
  let pos = start;
  if (
    tokens[pos]?.kind === "op" &&
    (tokens[pos]?.text === "-" || tokens[pos]?.text === "+")
  ) {
    sign = tokens[pos]?.text === "-" ? -1 : 1;
    pos++;
  }
  const tok = pos === end - 1 ? tokens[pos] : undefined;
  if (!tok) {
    return undefined;
  }
  if (tok.kind === "num") {
    const v = Number(tok.text.replaceAll("_", "")) * sign;
    return Number.isFinite(v) ? v : undefined;
  }
  if (sign !== 1) {
    return undefined;
  }
  if (tok.kind === "ident") {
    return tok.text === "True"
      ? true
      : tok.text === "False"
        ? false
        : tok.text === "None"
          ? null
          : undefined;
  }
  return tok.kind === "str" ? parseStr(tok.text)?.value : undefined;
}

function liveControl(
  value: Schema.Json,
  opts: Map<string, Schema.Json>,
): Bindings.Control | string {
  if (typeof value !== "number") {
    return opts.size > 0
      ? "Only a numeric live value takes bounds"
      : typeof value === "boolean"
        ? { kind: "boolean" }
        : typeof value === "string"
          ? { kind: "text" }
          : { kind: "json" };
  }
  for (const key of opts.keys()) {
    if (key !== "min" && key !== "max" && key !== "step" && key !== "continuous") {
      return `Unknown mori.live option '${key}'`;
    }
  }
  const [min, max, step, cont] = [
    opts.get("min"),
    opts.get("max"),
    opts.get("step"),
    opts.get("continuous"),
  ];
  if (
    typeof min !== "number" ||
    typeof max !== "number" ||
    typeof step !== "number" ||
    step <= 0 ||
    min > max ||
    (cont !== undefined && typeof cont !== "boolean")
  ) {
    return "A numeric live value needs min=, max=, and step= with min ≤ max and step > 0";
  }
  return cont === true
    ? { kind: "number", min, max, step, continuous: true }
    : { kind: "number", min, max, step };
}

const wrong = (problem: string) => ({ kind: "wrong", problem }) as const;

/** What to say of a call that a cell can only bind to a name of its own. */
const whole = (method: string) =>
  `mori.${method} has to be all that a var is set to, as in var x = mori.${method}(...)`;

function parseMoriCall(
  code: string,
  tokens: Tokens,
  name: string,
  rhsStart: number,
  rhsEnd: number,
  typeReads: Reads,
  scopes: Scopes,
):
  | {
      readonly kind: "load";
      readonly handle: string | null;
      readonly loadType: string | undefined;
    }
  | { readonly kind: "live"; readonly live: Graph.Live }
  | { readonly kind: "wrong"; readonly problem: string }
  | null {
  const method =
    tokens[rhsStart]?.text === "mori" && tokens[rhsStart + 1]?.text === "."
      ? tokens[rhsStart + 2]?.text
      : undefined;
  if (method !== "live" && method !== "load") {
    return null;
  }
  let pos = rhsStart + 3;
  let loadType: string | undefined;
  let typeSpan: readonly [number, number] | null = null;
  if (method === "load" && tokens[pos]?.text === "[") {
    const closeBr = findClose(tokens, pos, rhsEnd);
    const [oTok, cTok] = [tokens[pos], tokens[closeBr]];
    if (oTok && cTok) {
      loadType = code.slice(oTok.end, cTok.start).trim();
      typeSpan = [pos + 1, closeBr];
    }
    pos = closeBr + 1;
  }
  if (tokens[pos]?.text !== "(" || findClose(tokens, pos, rhsEnd) !== rhsEnd - 1) {
    return wrong(whole(method));
  }
  const args = commas(tokens, pos + 1, rhsEnd - 1).map((seg) =>
    tokens[seg.start]?.kind === "ident" && tokens[seg.start + 1]?.text === "="
      ? { key: tokens[seg.start]?.text ?? null, start: seg.start + 2, end: seg.end }
      : { key: null, start: seg.start, end: seg.end },
  );
  if (method === "load") {
    const first = args[0];
    const handle =
      args.length === 1 && first && first.key === null
        ? parseLiteral(tokens, first.start, first.end)
        : undefined;
    if (handle === null || typeof handle === "string") {
      if (typeSpan) {
        collectReads(tokens, typeSpan[0], typeSpan[1], scopes, typeReads);
      }
      return { kind: "load", handle, loadType };
    }
    return wrong('mori.load takes one name in quotes, as in mori.load("rows")');
  }
  const [first, ...rest] = args;
  const value =
    first && first.key === null
      ? parseLiteral(tokens, first.start, first.end)
      : undefined;
  if (value === undefined || value === null) {
    return wrong("mori.live takes a literal value as its first argument");
  }
  const opts = new Map<string, Schema.Json>();
  for (const arg of rest) {
    const decoded = parseLiteral(tokens, arg.start, arg.end);
    if (arg.key === null || decoded === undefined) {
      return wrong(
        "What follows the value of mori.live has to be named and literal, as in min=0.5",
      );
    }
    opts.set(arg.key, decoded);
  }
  const labelRaw = opts.get("label");
  if (labelRaw !== undefined && typeof labelRaw !== "string") {
    return wrong("The label of mori.live must be a string literal");
  }
  const label = typeof labelRaw === "string" && labelRaw !== "" ? labelRaw : undefined;
  opts.delete("label");
  const control = liveControl(value, opts);
  if (typeof control === "string") {
    return wrong(control);
  }
  return Bindings.accepts(control, value)
    ? {
        kind: "live",
        live: {
          kind: "live",
          name,
          ...(label && { label }),
          value,
          control,
          problem: null,
        },
      }
    : wrong(`${JSON.stringify(value)} is outside the control of ${name}`);
}

/** Reads one Mojo cell into top-level statements, defs, reads, live values, and forms. */
export function read(code: string): Cell {
  const { tokens, rawLines, error } = scan(code);
  const lines = code.split("\n");
  const statements: Array<Statement> = [];
  const topScope = new Set<string>();
  const readScope = new Set<string>();
  const defs: Array<string> = [];
  const varDefs: Array<string> = [];
  const declDefs: Array<string> = [];
  const declStmt = new Map<string, number>();
  const sites = new Map<string, Graph.Range>();
  const stmtReadsList: Array<Set<string>> = [];
  const uses = new Map<number, "outside" | "argument">();
  const liveByStmt: Array<Graph.Live | null> = [];
  const loadForms: Array<Extract<Graph.Form, { kind: "load" }>> = [];
  /** The tokens at which a call of `mori` begins that was read, well formed or not. */
  const readCalls = new Set<number>();
  const misuses: Array<Graph.Diagnostic> = [];
  const movedVars = new Set<string>();
  let hasWildcardImport = false;

  const addDef = (name: string, isVar: boolean, isLive = false) => {
    topScope.add(name);
    if (!isLive) {
      readScope.add(name);
    }
    if (name.startsWith("_")) {
      return;
    }
    if (!defs.includes(name)) {
      defs.push(name);
    }
    const target = isVar ? varDefs : declDefs;
    if (!target.includes(name)) {
      target.push(name);
    }
  };
  const recordMoved = (from: number, to: number) => {
    for (let p = from; p + 1 < to; p++) {
      const tok = tokens[p];
      const follow = tokens[p + 2];
      // Distinguish ownership transfer `a^` from bitwise XOR `a ^ b` and member `x.a^`.
      const isEnd =
        !follow ||
        follow.kind === "nl" ||
        follow.kind === "dedent" ||
        (follow.kind === "op" && TRANSFER_FOLLOW.has(follow.text));
      if (
        tok?.kind === "ident" &&
        tokens[p - 1]?.text !== "." &&
        tokens[p + 1]?.text === "^" &&
        isEnd &&
        varDefs.includes(tok.text)
      ) {
        movedVars.add(tok.text);
      }
    }
  };
  const consumeSuite = (pos: number): number => {
    let k = lineEnd(tokens, pos);
    if (tokens[k]?.kind === "nl") {
      k++;
    }
    return tokens[k]?.kind === "indent" ? findDedent(tokens, k) + 1 : k;
  };

  let afterSemi = false;
  for (let i = 0; i < tokens.length;) {
    const startTok = tokens[i];
    if (
      !startTok ||
      startTok.kind === "nl" ||
      startTok.kind === "indent" ||
      startTok.kind === "dedent" ||
      (startTok.kind === "op" && startTok.text === ";")
    ) {
      afterSemi = startTok?.kind === "op" && startTok.text === ";";
      i++;
      continue;
    }
    const stmtStart = i;
    const startLine = startTok.line;
    const stmtReads = new Reads();
    const stmtIdx = statements.length;
    while (tokens[i]?.kind === "op" && tokens[i]?.text === "@") {
      const le = lineEnd(tokens, i + 1);
      collectReads(tokens, i + 1, le, [readScope], stmtReads);
      i = le + 1;
      while (tokens[i]?.kind === "nl") {
        i++;
      }
    }
    const head = tokens[i];
    if (!head) {
      stmtReadsList.push(stmtReads);
      break;
    }

    const isComp =
      head.kind === "ident" &&
      (COMPOUND.has(head.text) ||
        (head.text === "comptime" &&
          (tokens[i + 1]?.text === "if" || tokens[i + 1]?.text === "for")));
    let stmtEnd = isComp ? consumeSuite(i) : simpleEnd(tokens, i);
    if (!isComp && tokens[stmtEnd]?.kind === "nl") {
      stmtEnd++;
    }
    const endedAtSemi = tokens[stmtEnd]?.kind === "op" && tokens[stmtEnd]?.text === ";";
    if (isComp) {
      while (stmtEnd < tokens.length) {
        let peek = stmtEnd;
        while (tokens[peek]?.kind === "nl") {
          peek++;
        }
        if (tokens[peek]?.kind === "ident" && CONT_KWS.has(tokens[peek]?.text ?? "")) {
          stmtEnd = consumeSuite(peek);
        } else {
          break;
        }
      }
    }
    let last = stmtEnd - 1;
    while (
      last > stmtStart &&
      (tokens[last]?.kind === "nl" || tokens[last]?.kind === "dedent")
    ) {
      last--;
    }
    const endLine = tokens[last]?.endLine ?? startLine;
    const stmtRaw = new Set<number>();
    for (let ln = startLine; ln <= endLine; ln++) {
      if (rawLines.has(ln)) {
        stmtRaw.add(ln);
      }
    }

    let kind: StatementKind = "stmt";
    let name: string | null = null;
    const names: Array<string> = [];
    let live: Graph.Live | null = null;
    let loadType: string | undefined;
    const scopeBefore = new Set(readScope);
    const topBefore = new Set(topScope);

    if (head.kind === "ident" && (head.text === "import" || head.text === "from")) {
      kind = "import";
      const imp = extractImports(tokens, i, stmtEnd);
      hasWildcardImport ||= imp.wildcard;
      names.push(...imp.names);
      for (const n of imp.names) {
        addDef(n, false);
        declStmt.set(n, stmtIdx);
      }
      name = names[0] ?? null;
    } else if (
      head.kind === "ident" &&
      (head.text === "struct" ||
        head.text === "trait" ||
        head.text === "def" ||
        head.text === "fn" ||
        head.text === "alias" ||
        (head.text === "comptime" &&
          tokens[i + 1]?.kind === "ident" &&
          tokens[i + 1]?.text !== "for" &&
          tokens[i + 1]?.text !== "if" &&
          tokens[i + 1]?.text !== "assert"))
    ) {
      kind =
        head.text === "fn" ? "def" : head.text === "alias" ? "comptime" : head.text;
      const nameTok = tokens[i + 1]?.kind === "ident" ? tokens[i + 1] : undefined;
      if (kind !== "comptime" && nameTok) {
        name = nameTok.text;
        names.push(name);
        addDef(name, false);
        declStmt.set(name, stmtIdx);
      }
      walkBlock(
        tokens,
        i,
        stmtEnd,
        [kind === "comptime" ? scopeBefore : readScope],
        stmtReads,
      );
      if (kind === "comptime" && nameTok) {
        name = nameTok.text;
        names.push(name);
        addDef(name, false);
        declStmt.set(name, stmtIdx);
      }
      if (nameTok && !nameTok.text.startsWith("_") && !sites.has(nameTok.text)) {
        sites.set(nameTok.text, rangeOf(nameTok));
      }
    } else if (
      head.kind === "ident" &&
      (head.text === "var" || head.text === "let" || head.text === "ref")
    ) {
      const isRef = head.text === "ref";
      let k = i + 1;
      if (isRef && tokens[k]?.text === "[") {
        const c = findClose(tokens, k, stmtEnd);
        collectReads(tokens, k + 1, c, [readScope], stmtReads);
        k = c + 1;
      }
      const le = simpleEnd(tokens, k, stmtEnd);
      const { colonPos, eqPos, targetEnd } = assignParts(tokens, k, le);
      const bound = new Set<string>();
      collectTargets(tokens, k, targetEnd, bound, sites);
      names.push(...bound);
      name = names[0] ?? null;
      const special =
        !isRef && names.length === 1 && name && eqPos >= 0
          ? parseMoriCall(code, tokens, name, eqPos + 1, le, stmtReads, [readScope])
          : null;
      if (special !== null) {
        readCalls.add(eqPos + 1);
      }
      if (special?.kind === "wrong") {
        const [from, to] = [tokens[eqPos + 1], tokens[le - 1]];
        if (from && to) {
          misuses.push(misuse(special.problem, from, to));
        }
      }
      if (special && special.kind !== "wrong") {
        if (colonPos >= 0) {
          collectReads(tokens, colonPos + 1, eqPos, [readScope], stmtReads);
        }
        if (special.kind === "live") {
          kind = "live";
          live = special.live;
        } else {
          kind = "load";
          loadType = special.loadType;
          loadForms.push({ kind: "load", name: name ?? "", handle: special.handle });
        }
      } else {
        kind = isRef ? "ref" : "var";
        if (colonPos >= 0) {
          collectReads(
            tokens,
            colonPos + 1,
            eqPos >= 0 ? eqPos : le,
            [readScope],
            stmtReads,
          );
        }
        if (eqPos >= 0) {
          collectReads(tokens, eqPos + 1, le, [readScope], stmtReads);
          recordMoved(eqPos + 1, le);
        }
      }
      for (const n of names) {
        addDef(n, !isRef, kind === "live");
      }
    } else {
      walkBlock(tokens, i, stmtEnd, [readScope], stmtReads);
      if (head.kind !== "ident" || !CTRL_BLOCKS.has(head.text)) {
        const { eqPos, targetEnd } = assignParts(tokens, i, stmtEnd);
        if (eqPos >= 0) {
          const reassigned = new Set<string>();
          collectTargets(tokens, i, targetEnd, reassigned);
          reassigned.forEach((n) => movedVars.delete(n));
          recordMoved(eqPos + 1, stmtEnd);
        } else {
          recordMoved(i, stmtEnd);
        }
      }
    }

    const extReads = new Set<string>();
    for (const r of stmtReads) {
      if (
        !topBefore.has(r) &&
        (kind === "def" || kind === "struct" || kind === "trait" ? r !== name : true)
      ) {
        extReads.add(r);
      }
    }
    for (const [offset, r] of stmtReads.outer) {
      if (extReads.has(r)) {
        uses.set(offset, "outside");
      }
    }
    for (const offset of stmtReads.parameters) {
      uses.set(offset, "argument");
    }
    stmtReadsList.push(extReads);
    statements.push({
      kind,
      name,
      names,
      startLine,
      startCol: afterSemi || endedAtSemi ? startTok.col : 0,
      endLine,
      code:
        afterSemi || endedAtSemi
          ? code.slice(startTok.start, tokens[last]?.end ?? startTok.end)
          : lines.slice(startLine, endLine + 1).join("\n"),
      reads: [...stmtReads],
      rawLines: stmtRaw,
      ...(loadType !== undefined && { loadType }),
    });
    liveByStmt.push(live);
    afterSemi = endedAtSemi;
    i = endedAtSemi ? stmtEnd + 1 : stmtEnd;
  }

  tokens.forEach((token, at) => {
    const method = tokens[at + 2];
    if (
      token.kind === "ident" &&
      token.text === "mori" &&
      tokens[at - 1]?.text !== "." &&
      tokens[at + 1]?.text === "." &&
      (method?.text === "live" || method?.text === "load") &&
      !readCalls.has(at)
    ) {
      misuses.push(misuse(whole(method.text), token, method));
    }
  });

  const allReads = new Set<string>();
  stmtReadsList.forEach((set, idx) => {
    for (const r of set) {
      const owner = declStmt.get(r);
      if (owner === undefined || owner === idx) {
        allReads.add(r);
      }
    }
  });
  movedVars.forEach((m) => sites.delete(m));
  let form: Graph.Form | null = null;
  const lives: Array<Graph.Declared> = [];
  if (statements.length === 1 && loadForms[0]) {
    form = loadForms[0];
  } else if (statements.length === 1 && liveByStmt[0]) {
    form = liveByStmt[0];
  } else {
    liveByStmt.forEach((entry, idx) => {
      if (entry) {
        lives.push({
          ...entry,
          read: statements.some(
            (s, sIdx) => sIdx !== idx && s.reads.includes(entry.name),
          ),
        });
      }
    });
  }

  return {
    defs: defs.filter((d) => !movedVars.has(d)),
    varDefs: varDefs.filter((v) => !movedVars.has(v)),
    declDefs,
    reads: [...allReads],
    sites,
    statements,
    hasWildcardImport,
    error: error ?? misuses[0] ?? null,
    form,
    lives,
    uses,
  };
}

/** Describes a Mojo cell for clients, extracting top-level scalar literal `var`s as parameters. */
export function describe(code: string): Cells.Description {
  const empty: Cells.Description = { language: "mojo", parameters: [], sql: null };
  const { tokens, error } = scan(code);
  const cell = error === null && tokens.length > 0 ? read(code) : null;
  if (!cell || cell.statements.length === 0 || cell.form !== null) {
    return empty;
  }
  const parameters: Array<Syntax.Parameter> = [];
  const seen = new Set<string>();
  let pos = 0;
  for (const stmt of cell.statements) {
    if (
      stmt.kind !== "var" ||
      stmt.names.length !== 1 ||
      !stmt.name ||
      stmt.name.startsWith("_") ||
      seen.has(stmt.name)
    ) {
      return empty;
    }
    while (
      pos < tokens.length &&
      ((tokens[pos]?.line ?? 0) < stmt.startLine ||
        tokens[pos]?.kind === "nl" ||
        (tokens[pos]?.kind === "op" && tokens[pos]?.text === ";"))
    ) {
      pos++;
    }
    const le = simpleEnd(tokens, pos);
    const { eqPos } = assignParts(tokens, pos, le);
    const rhsStart = eqPos >= 0 ? tokens[eqPos + 1] : undefined;
    const rhsEnd = le > eqPos + 1 ? tokens[le - 1] : undefined;
    const value = rhsStart && rhsEnd ? parseLiteral(tokens, eqPos + 1, le) : undefined;
    if (!rhsStart || !rhsEnd || value === undefined || value === null) {
      return empty;
    }
    let literal: Syntax.Parameter["literal"];
    if (typeof value === "number") {
      const raw = code.slice(rhsStart.start, rhsEnd.end);
      const integer = !/[.eE]/.test(raw) || /^[-+]?0[xob]/i.test(raw);
      if (integer && !Number.isSafeInteger(value)) {
        return empty;
      }
      literal = { kind: "number", value, integer };
    } else if (typeof value === "boolean") {
      literal = { kind: "boolean", value, spelling: ["False", "True"] };
    } else if (typeof value === "string") {
      const str = parseStr(rhsEnd.text);
      if (!str) {
        return empty;
      }
      literal = { kind: "text", value: str.value, quote: str.quote };
    } else {
      return empty;
    }
    seen.add(stmt.name);
    parameters.push({
      name: stmt.name,
      range: Syntax.range(code, rhsStart.start, rhsEnd.end),
      literal,
    });
    pos = le + 1;
  }
  return { ...empty, parameters };
}
