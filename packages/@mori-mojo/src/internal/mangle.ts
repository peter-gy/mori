/**
 * Token-aware Mojo identifier helpers for code generation: cell-private and moved-variable
 * mangling, backtick-safe identifier quoting, and depth-0 `def` header scanning.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import type * as Reader from "../Reader.ts";

const MOJO_KEYWORDS = new Set(
  "False None True and as assert async await break case class comptime continue def del elif else except finally fn for from global if imm import in is lambda let match mut nonlocal not or pass raise raises ref return struct trait try var while with yield Self self alias __mlir_op __mlir_attr __mlir_type".split(
    " ",
  ),
);

/** Short deterministic hex tag for sanitized symbol and alias names. */
export function shortHash(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 10);
}

/** Sanitizes a cell id into a short valid Mojo identifier suffix for readable dumps. */
export function sanitizeTag(id: string): string {
  const clean = id.replaceAll(/[^A-Za-z0-9_]+/g, "_").replaceAll(/^_+|_+$/g, "");

  return clean === "" ? shortHash(id).slice(0, 6) : clean.slice(0, 24);
}

/** Returns a Mojo-safe identifier suffix for `comptime __T_<alias>` / `__H_<alias>`. */
export function safeAlias(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !MOJO_KEYWORDS.has(name)) {
    return name;
  }
  const clean = name.replaceAll(/[^A-Za-z0-9_]+/g, "_").replaceAll(/^_+|_+$/g, "");

  return `${clean || "v"}_${shortHash(name).slice(0, 6)}`;
}

/** Formats a Mojo variable or declaration name, wrapping keywords or spaces in backticks. */
export function mojoRef(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !MOJO_KEYWORDS.has(name)) {
    return name;
  }

  return `\`${name}\``;
}

/** Text from the compiler or the worker, with the names that people wrote. */
export function unmangle(text: string): string {
  return text
    .replaceAll(/\b__mori_[pm]_\d+_/g, "")
    .replaceAll(/\b__mori_v_/g, "")
    .replaceAll(/\b__mori_u_[0-9a-f]+\./g, "");
}

/** Whether `name` is a cell-private `_`-prefixed name (excluding `_` and `__dunders__`). */
export function isCellPrivateName(name: string): boolean {
  return (
    name.length > 1 &&
    name.startsWith("_") &&
    !(name.startsWith("__") && name.endsWith("__"))
  );
}

/**
 * Renames expressions inside `{...}` interpolations of a Mojo t-string literal,
 * preserving escaped `{{`/`}}` braces and trailing `:format` specifiers.
 */
function renameTString(literal: string, renames: ReadonlyMap<string, string>): string {
  const quoteIdx = literal.search(/['"]/);

  if (quoteIdx < 0) {
    return literal;
  }
  const prefix = literal.slice(0, quoteIdx);
  const quote = literal[quoteIdx];
  const triple = literal[quoteIdx + 1] === quote && literal[quoteIdx + 2] === quote;
  const delimLen = triple ? 3 : 1;
  const delim = literal.slice(quoteIdx, quoteIdx + delimLen);
  const body = literal.slice(quoteIdx + delimLen, literal.length - delimLen);
  const out: Array<string> = [prefix, delim];
  let i = 0;

  while (i < body.length) {
    if (body[i] === "\\") {
      out.push(body.slice(i, i + 2));
      i += 2;
      continue;
    }
    if (body[i] === "{" && body[i + 1] === "{") {
      out.push("{{");
      i += 2;
      continue;
    }
    if (body[i] === "}" && body[i + 1] === "}") {
      out.push("}}");
      i += 2;
      continue;
    }
    if (body[i] === "{") {
      let depth = 1;
      let j = i + 1;
      let colonAt = -1;
      let inSubStr: string | null = null;

      while (j < body.length && depth > 0) {
        const c = body[j];

        if (inSubStr !== null) {
          if (c === "\\") {
            j += 2;
            continue;
          }
          if (c === inSubStr) {
            inSubStr = null;
          }
          j += 1;
          continue;
        }
        if (c === '"' || c === "'") {
          inSubStr = c;
        } else if (c === "{" || c === "(" || c === "[") {
          depth += 1;
        } else if (c === "}" || c === ")" || c === "]") {
          depth -= 1;
          if (depth === 0) {
            break;
          }
        } else if (depth === 1 && c === ":" && colonAt < 0) {
          colonAt = j;
        }
        j += 1;
      }
      const exprEnd = colonAt >= 0 ? colonAt : j;
      const expr = body.slice(i + 1, exprEnd);
      const spec = colonAt >= 0 ? body.slice(colonAt, j) : "";

      out.push("{", renameIdentifiers(expr, renames), spec, body[j] ?? "");
      i = j + 1;
      continue;
    }
    out.push(body[i]);
    i += 1;
  }
  out.push(delim);

  return out.join("");
}

/**
 * Replaces non-member, non-keyword-argument identifier tokens in `code` according to
 * `renames`, renaming inside t-string `{...}` interpolations while leaving ordinary
 * strings, comments, `.member` accesses, and `kw=val` parameter names untouched.
 */
export function renameIdentifiers(
  code: string,
  renames: ReadonlyMap<string, string>,
): string {
  if (renames.size === 0) {
    return code;
  }
  const out: Array<string> = [];
  let i = 0;
  let lastNonWs = "";
  let bracketDepth = 0;

  while (i < code.length) {
    const ch = code[i];

    // Comments: copy verbatim to end of line.
    if (ch === "#") {
      const nl = code.indexOf("\n", i);
      const end = nl === -1 ? code.length : nl;

      out.push(code.slice(i, end));
      i = end;
      continue;
    }

    // String literals (including triple-quoted and 1–2 char prefixed strings like r"...", t"...", rt"...").
    const prefMatch = /^([rRbBfFtTuU]{1,2})(['"])/.exec(code.slice(i));

    if (ch === '"' || ch === "'" || prefMatch !== null) {
      const start = i;
      const pref = prefMatch?.[1] ?? "";

      i += pref.length;
      const quote = code[i];
      const triple = code[i + 1] === quote && code[i + 2] === quote;

      i += triple ? 3 : 1;
      while (i < code.length) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (triple) {
          if (code[i] === quote && code[i + 1] === quote && code[i + 2] === quote) {
            i += 3;
            break;
          }
          i += 1;
        } else if (code[i] === quote) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      const lit = code.slice(start, i);

      out.push(/[tT]/.test(pref) ? renameTString(lit, renames) : lit);
      lastNonWs = quote;
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      bracketDepth += 1;
      out.push(ch);
      lastNonWs = ch;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      out.push(ch);
      lastNonWs = ch;
      i += 1;
      continue;
    }

    // Identifiers.
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;

      i += 1;
      while (i < code.length && /[A-Za-z0-9_]/.test(code[i])) {
        i += 1;
      }
      const word = code.slice(start, i);
      // Skip keyword argument names inside `(...)`/`[...]` (`f(_x=_x)` -> keep left `_x`).
      let look = i;

      while (look < code.length && (code[look] === " " || code[look] === "\t")) {
        look += 1;
      }
      const isKeywordArg =
        bracketDepth > 0 &&
        code[look] === "=" &&
        code[look + 1] !== "=" &&
        (lastNonWs === "(" ||
          lastNonWs === "[" ||
          lastNonWs === "," ||
          lastNonWs === "*");
      const replacement =
        lastNonWs !== "." && !isKeywordArg ? renames.get(word) : undefined;

      out.push(replacement ?? word);
      lastNonWs = word;
      continue;
    }

    out.push(ch);
    if (!/\s/.test(ch)) {
      lastNonWs = ch;
    }
    i += 1;
  }

  return out.join("");
}

/**
 * Renames the LHS variable target(s) of a top-level `var` statement (`var k = 10` ->
 * `var __mori_v_k = 10`), leaving type annotations and the RHS untouched.
 */
export function renameVarDeclarationTargets(
  stmtCode: string,
  targetRenames: ReadonlyMap<string, string>,
): string {
  // Locate top-level `=` outside brackets/strings so we only rewrite the LHS binding target.
  let eqPos = -1;
  let depth = 0;
  let inStr: string | null = null;

  for (let i = 0; i < stmtCode.length; i++) {
    const ch = stmtCode[i];

    if (inStr !== null) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
    } else if (ch === "#") {
      while (i < stmtCode.length && stmtCode[i] !== "\n") {
        i += 1;
      }
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === "=") {
      eqPos = i;
      break;
    }
  }
  const lhsEnd = eqPos >= 0 ? eqPos : stmtCode.length;
  const lhs = stmtCode.slice(0, lhsEnd);
  const rhs = stmtCode.slice(lhsEnd);
  // Stop before any type annotation `:` at depth 0 on the LHS.
  const colonPos = lhs.indexOf(":");
  const head = colonPos >= 0 ? lhs.slice(0, colonPos) : lhs;
  const annot = colonPos >= 0 ? lhs.slice(colonPos) : "";

  return renameIdentifiers(head, targetRenames) + annot + rhs;
}

/** Finds the line index and column of the depth-0 suite `:` terminating a `def`/`fn` header. */
function findDefSuiteColon(rawLines: ReadonlyArray<string>) {
  let defLine = 0;

  while (defLine < rawLines.length && rawLines[defLine].trimStart().startsWith("@")) {
    defLine += 1;
  }
  let headerEnd = defLine;
  let colonCol = -1;
  let depth = 0;
  let inStr: string | null = null;

  for (let i = defLine; i < rawLines.length; i++) {
    const ln = rawLines[i];

    for (let c = 0; c < ln.length; c++) {
      const ch = ln[c];

      if (inStr !== null) {
        if (ch === "\\") {
          c += 1;
        } else if (ch === inStr) {
          inStr = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        inStr = ch;
      } else if (ch === "#") {
        break;
      } else if (ch === "(" || ch === "[" || ch === "{") {
        depth += 1;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && ch === ":") {
        headerEnd = i;
        colonCol = c;
      }
    }
    if (colonCol >= 0) {
      break;
    }
  }

  return { headerEnd, colonCol };
}

/** Whether a `def`/`fn` header declares `raises` before its depth-0 suite colon. */
export function defHeaderRaises(code: string): boolean {
  const rawLines = code.split("\n");
  const { headerEnd, colonCol } = findDefSuiteColon(rawLines);
  const parts: Array<string> = [];

  for (let i = 0; i <= headerEnd; i++) {
    const ln = rawLines[i] ?? "";

    parts.push(i === headerEnd && colonCol >= 0 ? ln.slice(0, colonCol) : ln);
  }
  const header = parts.join(" ");
  // Check only outside parentheses so a parameter named `raises` or a type inside `(...)` does not match.
  let depth = 0;
  let outside = "";

  for (let i = 0; i < header.length; i++) {
    const ch = header[i];

    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      outside += ch;
    }
  }

  return /\braises\b/.test(outside);
}

/** Splits one-line `def` suites cleanly and injects `ref` borrow lines at the start of the body. */
export function injectRefsIntoDef(
  stmt: Reader.Statement,
  stmtCode: string,
  refLines: ReadonlyArray<string>,
  baseIndent: string,
): Array<{
  readonly text: string;
  readonly cellLine: number | null;
  readonly indentCols: number;
}> {
  const rawLines = stmtCode.split("\n");
  const { headerEnd, colonCol } = findDefSuiteColon(rawLines);
  const out: Array<{
    readonly text: string;
    readonly cellLine: number | null;
    readonly indentCols: number;
  }> = [];
  const headerLine = rawLines[headerEnd] ?? "";
  const afterColon = colonCol >= 0 ? headerLine.slice(colonCol + 1).trim() : "";
  /** How many columns further right line `i` of the statement goes than in the cell. */
  const indentOf = (i: number) => baseIndent.length - (i === 0 ? stmt.startCol : 0);

  // One-line def (`def f(x: Int) -> Int: return x + k`): split into indented suite before injecting refs.
  if (colonCol >= 0 && afterColon !== "" && !afterColon.startsWith("#")) {
    for (let i = 0; i < headerEnd; i++) {
      out.push({
        text: baseIndent + rawLines[i],
        cellLine: stmt.startLine + i,
        indentCols: indentOf(i),
      });
    }
    out.push({
      text: baseIndent + headerLine.slice(0, colonCol + 1),
      cellLine: stmt.startLine + headerEnd,
      indentCols: indentOf(headerEnd),
    });
    for (const rl of refLines) {
      out.push({ text: baseIndent + "    " + rl, cellLine: null, indentCols: 0 });
    }
    out.push({
      text: baseIndent + "    " + afterColon,
      cellLine: stmt.startLine + headerEnd,
      indentCols: indentOf(headerEnd) + 4 - headerLine.indexOf(afterColon, colonCol),
    });
    for (let i = headerEnd + 1; i < rawLines.length; i++) {
      const cellLine = stmt.startLine + i;
      const isRaw = stmt.rawLines.has(cellLine);

      out.push({
        text: isRaw ? rawLines[i] : baseIndent + rawLines[i],
        cellLine,
        indentCols: isRaw ? 0 : baseIndent.length,
      });
    }

    return out;
  }

  let bodyIndent = "    ";

  for (let i = headerEnd + 1; i < rawLines.length; i++) {
    if (rawLines[i].trim().length > 0) {
      const m = /^(\s+)/.exec(rawLines[i]);

      if (m?.[1] !== undefined) {
        bodyIndent = m[1];
      }
      break;
    }
  }

  for (let i = 0; i <= headerEnd; i++) {
    out.push({
      text: baseIndent + rawLines[i],
      cellLine: stmt.startLine + i,
      indentCols: indentOf(i),
    });
  }
  for (const rl of refLines) {
    out.push({ text: baseIndent + bodyIndent + rl, cellLine: null, indentCols: 0 });
  }
  for (let i = headerEnd + 1; i < rawLines.length; i++) {
    const cellLine = stmt.startLine + i;
    const isRaw = stmt.rawLines.has(cellLine);

    out.push({
      text: isRaw ? rawLines[i] : baseIndent + rawLines[i],
      cellLine,
      indentCols: isRaw ? 0 : baseIndent.length,
    });
  }

  return out;
}
