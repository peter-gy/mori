/**
 * Parses `mojo build --diagnostic-format json` stderr into per-cell `Graph.Diagnostic`
 * records, attributing `mori_rt` instantiation chains, anchor-origin borrowed-view errors,
 * and private or moved-away cross-cell references to the exact owning cell and range.
 *
 * @module
 */
import type * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import { Schema } from "effect";
import type * as Codegen from "../Codegen.ts";
import * as Mangle from "./mangle.ts";

const RawLocationSchema = Schema.Struct({
  line: Schema.optional(Schema.Number),
  column: Schema.optional(Schema.Number),
});

const RawDiagnosticLineSchema = Schema.Struct({
  kind: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  diagnostic: Schema.optional(
    Schema.Struct({
      file: Schema.optional(Schema.String),
      text: Schema.optional(Schema.String),
      location: Schema.optional(RawLocationSchema),
    }),
  ),
});

const decodeDiagLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(RawDiagnosticLineSchema),
);

/** One parsed Mojo compiler diagnostic entry with any attached note chain. */
export interface ParsedDiagnostic {
  readonly cellId: string | null;
  readonly severity: "error" | "warning";
  readonly line: number;
  readonly col: number;
  readonly message: string;
  readonly siteOverride?: string | undefined;
  /** Placed on a line that code generation wrote, which has no place in the cell. */
  readonly isSynthetic?: boolean | undefined;
  readonly notes: ReadonlyArray<{
    readonly cellId: string | null;
    readonly message: string;
  }>;
}

const BORROWED_VIEW_REASON =
  "across cells because it holds a borrowed view or pointer. Copy it to an owning value (such as List(...) or String(...)) instead.";

function isBoilerplateNote(message: string): boolean {
  const lower = message.toLowerCase();

  return (
    lower === "function instantiation failed" ||
    lower.startsWith("call expansion failed") ||
    lower.startsWith("error recurses") ||
    lower.startsWith("remaining errors after") ||
    lower === "origin was invalidated here"
  );
}

/** Why the last line of a cell cannot be shown, from what the compiler says it is. */
function withoutValue(notes: ReadonlyArray<string>): string {
  const what =
    notes
      .map((note) => /cannot be converted from (.+) to '[^']*'$/.exec(note)?.[1])
      .find((found) => found !== undefined) ?? "";
  const type = /^'AnyStruct\[(.+)\]'$/.exec(what)?.[1];
  const literal = /^(list|dictionary|set) literal$/.exec(what)?.[1];

  if (type !== undefined) {
    return `${type} is a type, which has no value to show`;
  }
  if (literal !== undefined) {
    return `Mojo finds no type that fits all of this ${literal}. Its items must have one type, and an empty one needs a declared type, such as ${literal === "dictionary" ? "Dict[String, Int]()" : "List[Int]()"}`;
  }

  return what === "unknown overload"
    ? "This function is not called, so there is no value to show. Add ()"
    : "This expression has no value to show";
}

/** What the compiler says of a change to a value that the code can only read. */
const immutable =
  /must be mutable|mutating method on rvalue|cannot be converted from .+ to 'MutSpan\[/;

/** One line of a cell as the compiler saw it, and the column it points at. */
interface Place {
  readonly text: string;
  readonly column: number;
  readonly origin: Codegen.LineOrigin;
}

/**
 * Why the code at `place` cannot change a value, or null when only the compiler knows. The
 * compiler points at the variable, at the bracket or the dot after it, as in `words[0] = 1`,
 * or at a call that no overload fits, as in `sort(words)`.
 */
function unchangeable(
  { text, column, origin }: Place,
  { slots }: Codegen.GeneratedUnit,
  part: Codegen.Part | undefined,
): string | null {
  const rest = text.slice(column);
  const lines = part?.code.split("\n").slice(0, origin.cellLine) ?? [];
  const lineStart = lines.reduce((sum, line) => sum + line.length + 1, 0);
  const owner = /([A-Za-z_]\w*)((?:\.\w+|\[[^\]]*\])*)$/.exec(text.slice(0, column));
  const call = /^\w+\(\s*(?=[A-Za-z_])/.exec(rest);

  for (const at of [
    ...(owner === null ? [] : [owner.index]),
    column,
    ...(call === null ? [] : [column + call[0].length]),
  ]) {
    const name = /^[A-Za-z_]\w*/.exec(text.slice(at))?.[0] ?? "";
    const use = part?.cell.uses.get(lineStart + at - origin.indentCols);
    const slot = slots.get(name);

    if (use === "outside" && slot !== undefined && slot.cellId !== origin.cellId) {
      return `Another cell defines ${name}, so this one can only read it. Change it there, or change a copy, such as ${name}.copy()`;
    }
    // An item can also be read-only because of the type of the argument, such as a `Span`.
    if (text.slice(at, column + 1).includes("[")) {
      continue;
    }
    if (name === "self") {
      return "This method can only read self. Write mut self to change it";
    }
    if (use === "argument") {
      return `This function can only read its argument ${name}. Write mut ${name} to change the caller's value, or var ${name} to give the function a value of its own`;
    }
  }

  return null;
}

/** How to declare a list that can grow, for a method that an `Array` lacks. */
function fixedLength(message: string, { text, column }: Place): string | null {
  const [, item, method] =
    /^'Array\[(.+), [^,]+\]' value has no attribute '(append|clear|extend|insert|pop|remove|reserve|resize|shrink)'$/.exec(
      message,
    ) ?? [];

  if (item === undefined || method === undefined) {
    return null;
  }
  const name =
    /(?:^|[^\w.])([A-Za-z_]\w*)$/.exec(text.slice(0, column))?.[1] ?? "items";

  return `A list literal makes an Array, whose length is fixed, so it has no ${method}. Declare a List, as in var ${name}: List[${item}] = [...]`;
}

/** Whether the compiler stopped at the `f` or at the quote of an f-string. */
const isFString = (text: string, column: number): boolean =>
  /(?:^|\W)[fF]$/.test(text.slice(0, column))
    ? /^["']/.test(text.slice(column))
    : /^[fF]["']/.test(text.slice(column));

/**
 * What is wrong where the compiler expected a closing parenthesis, or null when one of the
 * cell is missing. The last expression of a cell is compiled inside parentheses.
 */
function unexpected(
  text: string,
  column: number,
  line: number,
  { lineMap, source }: Codegen.GeneratedUnit,
): string | null {
  let first = line;

  while (lineMap.has(first - 1) && lineMap.get(first - 1)?.synthetic !== true) {
    first -= 1;
  }
  const lines = source.split("\n");
  const before = [...lines.slice(first - 1, line - 1), text.slice(0, column)].join(
    "\n",
  );
  const isShown = lines[first - 2]?.includes("mori_show(") === true;

  return isShown && before.split("(").length === before.split(")").length
    ? "Expected the end of the expression here"
    : null;
}

/**
 * Parses Mojo JSON diagnostics, resolving instantiation note chains and translating
 * anchor-origin store rejections and private/moved-away name references.
 */
export function parseDiagnostics(
  stderr: string,
  srcPath: string,
  unit: Codegen.GeneratedUnit,
  partsById: ReadonlyMap<string, Codegen.Part>,
): Array<ParsedDiagnostic> {
  interface RawEntry {
    readonly severity: "error" | "warning" | "note";
    readonly message: string;
    readonly file: string | undefined;
    readonly text: string;
    readonly rawLine: number;
    readonly rawCol: number;
    readonly origin: Codegen.LineOrigin | undefined;
  }

  const entries: Array<RawEntry> = [];

  for (const line of stderr.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed.startsWith("{")) {
      // The compiler writes notes about code of its standard library as plain text.
      const note = /^\S.*?:\d+:\d+: note: (.+)$/.exec(trimmed)?.[1];

      if (note !== undefined) {
        entries.push({
          severity: "note",
          message: note,
          file: undefined,
          text: "",
          rawLine: 0,
          rawCol: 0,
          origin: undefined,
        });
      }
      continue;
    }
    let parsed: typeof RawDiagnosticLineSchema.Type;

    try {
      parsed = decodeDiagLine(trimmed);
    } catch {
      continue;
    }
    const message = parsed.message ?? "";

    if (
      message === "" ||
      message.includes("failed to parse the provided Mojo source module") ||
      message.includes("failed to run the pass manager") ||
      message.includes("errors occurred during compilation")
    ) {
      continue;
    }
    const kind = parsed.kind ?? "error";
    const severity: RawEntry["severity"] =
      kind === "warning" ? "warning" : kind === "note" ? "note" : "error";
    const d = parsed.diagnostic;
    const rawLine = d?.location?.line ?? 0;
    const text = d?.text ?? "";
    // The compiler counts bytes, and generated names are longer than the ones people wrote.
    const before = Buffer.from(text).subarray(0, d?.location?.column ?? 0);
    const rawCol = Mangle.unmangle(before.toString()).length;
    const isOurFile = d?.file === undefined || d.file === srcPath;
    const origin = isOurFile ? unit.lineMap.get(rawLine) : undefined;

    entries.push({
      severity,
      message,
      file: d?.file,
      text,
      rawLine,
      rawCol,
      origin,
    });
  }

  // Group each top-level error/warning with the contiguous `note` entries that follow it.
  type HeadEntry = RawEntry & { readonly severity: "error" | "warning" };
  const groups: Array<{ readonly head: HeadEntry; readonly notes: Array<RawEntry> }> =
    [];

  for (const entry of entries) {
    if (entry.severity === "note") {
      const last = groups.at(-1);

      if (last !== undefined) {
        last.notes.push(entry);
      }
    } else {
      groups.push({ head: { ...entry, severity: entry.severity }, notes: [] });
    }
  }

  const results: Array<ParsedDiagnostic> = [];

  for (const { head, notes } of groups) {
    // Filter compiler warnings emitted on synthetic wrapper/epilogue lines outside user code.
    if (
      head.severity === "warning" &&
      (head.origin === undefined || head.origin.synthetic)
    ) {
      continue;
    }

    // Check for borrowed-view `comptime assert` either on head or in its note chain.
    const borrowedNote = [head, ...notes].find((e) =>
      e.message.includes("Cannot store '"),
    );

    if (borrowedNote !== undefined) {
      const borrowedVar = /Cannot store '([^']+)' across cells/.exec(
        borrowedNote.message,
      )?.[1];
      const slot = borrowedVar !== undefined ? unit.slots.get(borrowedVar) : undefined;

      results.push({
        cellId: slot?.cellId ?? head.origin?.cellId ?? null,
        severity: "error",
        line: head.origin?.cellLine ?? 0,
        col: 0,
        message: borrowedNote.message.replace(/^constraint failed:\s*/i, ""),
        siteOverride: borrowedVar,
        notes: [],
      });
      continue;
    }

    // Anchor-origin borrow-checker rejection on a `mori_store["<name>"]` line.
    const storeVar =
      head.origin?.storeVar ?? /mori_store\["([^"]+)"\]/.exec(head.text)?.[1];

    if (
      head.severity === "error" &&
      storeVar !== undefined &&
      (head.message.includes("use of invalidated interior reference") ||
        head.message.includes("use of uninitialized value"))
    ) {
      const slot = unit.slots.get(storeVar);

      results.push({
        cellId: slot?.cellId ?? head.origin?.cellId ?? null,
        severity: "error",
        line: head.origin?.cellLine ?? 0,
        col: 0,
        message: `Cannot store '${storeVar}' ${BORROWED_VIEW_REASON}`,
        siteOverride: storeVar,
        notes: [],
      });
      continue;
    }

    // Returning a borrowed view tied to a closure function's local `__mori_anchor` (for example
    // `def k() -> StaticString: return StringSpan(s)` or returning a borrowed iterator).
    const mentionsAnchor = [head, ...notes].some((e) =>
      e.message.includes("__mori_anchor"),
    );

    if (head.severity === "error" && mentionsAnchor) {
      const frame =
        head.origin !== undefined && !head.origin.synthetic
          ? head
          : (notes.find((n) => n.origin !== undefined && !n.origin.synthetic) ?? head);
      const isReturn = frame.text.trimStart().startsWith("return ");

      results.push({
        cellId: frame.origin?.cellId ?? null,
        severity: "error",
        line: frame.origin ? frame.origin.cellLine : Math.max(0, frame.rawLine - 1),
        col: frame.origin
          ? Math.max(0, frame.rawCol - frame.origin.indentCols)
          : frame.rawCol,
        message: isReturn
          ? "Cannot return a borrowed view or iterator of a cell variable from a function. Copy it to an owning value (such as String(...) or List(...)) instead."
          : "Cannot keep a borrowed view or iterator of a cell variable across cells. Copy it to an owning value (such as String(...) or List(...)) instead.",
        notes: [],
      });
      continue;
    }

    // `mori_show` takes any value, so what it refuses has none that the cell could show.
    if (head.message === "no matching function in call to 'mori_show'") {
      const next = unit.lineMap.get(head.rawLine + 1);
      const indent = head.text.length - head.text.trimStart().length + 1;

      results.push({
        cellId: head.origin?.cellId ?? null,
        severity: "error",
        line: head.origin?.cellLine ?? 0,
        col: Math.max(0, indent - (next?.indentCols ?? indent)),
        message: Mangle.unmangle(withoutValue(notes.map((note) => note.message))),
        notes: [],
      });
      continue;
    }

    // Determine owning cell and best source line: if head is synthetic or outside our file
    // (for example `mori_rt/__init__.mojo`), walk the note chain for the deepest user frame.
    let bestOrigin = head.origin;
    let bestCol = head.rawCol;

    if (bestOrigin === undefined || bestOrigin.synthetic) {
      const userFrame = notes.find(
        (n) => n.origin !== undefined && !n.origin.synthetic,
      );
      const anyFrame = notes.find((n) => n.origin !== undefined);
      const chosen = userFrame ?? anyFrame;

      if (chosen?.origin !== undefined) {
        bestOrigin = chosen.origin;
        bestCol = chosen.rawCol;
      }
    }

    // When Mojo reports a bare "function instantiation failed", lift the last informative
    // note from the chain so the user sees the actual reason.
    let message = head.message;

    if (head.severity === "error" && message === "function instantiation failed") {
      const informative = [...notes]
        .reverse()
        .find((n) => !isBoilerplateNote(n.message));

      if (informative !== undefined) {
        message = informative.message.replace(/^constraint failed:\s*/i, "");
      }
    }

    // Enrich unknown-declaration errors when another cell defined a private `_name` or moved a var away.
    const unknownName = /use of unknown declaration '([^']+)'/.exec(message)?.[1];

    if (unknownName !== undefined && bestOrigin !== undefined) {
      const privateOwner = unit.privateOwners.get(unknownName);
      const movedOwner = unit.movedOwners.get(unknownName);

      if (privateOwner !== undefined && privateOwner !== bestOrigin.cellId) {
        message = `Use of unknown declaration '${unknownName}': '${unknownName}' is private to its cell`;
      } else if (movedOwner !== undefined && movedOwner !== bestOrigin.cellId) {
        message = `Use of unknown declaration '${unknownName}': '${unknownName}' was moved away in its cell`;
      }
    }

    const text = Mangle.unmangle(head.text);
    let explained: string | null = null;

    if (head.origin !== undefined) {
      const place = { text, column: head.rawCol, origin: head.origin };

      if ([head, ...notes].some((entry) => immutable.test(entry.message))) {
        explained = unchangeable(place, unit, partsById.get(head.origin.cellId));
      } else if (isFString(text, head.rawCol)) {
        explained = 'Mojo has no f-strings. Write t"…" to put values into a text';
      } else if (message.startsWith("expected ')' in ")) {
        explained = unexpected(text, head.rawCol, head.rawLine, unit);
      } else {
        explained = fixedLength(Mangle.unmangle(message), place);
      }
    }
    message = explained ?? message;

    const cleanedMessage = Mangle.unmangle(message);
    const attachedNotes = (explained === null ? notes : [])
      .filter((n) => !isBoilerplateNote(n.message) && n.message !== message)
      .flatMap((n) =>
        n.origin !== undefined
          ? [{ cellId: n.origin.cellId, message: Mangle.unmangle(n.message) }]
          : [],
      );

    results.push({
      cellId: bestOrigin?.cellId ?? null,
      severity: head.severity,
      line: bestOrigin ? bestOrigin.cellLine : Math.max(0, head.rawLine - 1),
      col: bestOrigin ? Math.max(0, bestCol - bestOrigin.indentCols) : head.rawCol,
      message: cleanedMessage,
      isSynthetic: bestOrigin?.synthetic,
      notes: attachedNotes,
    });
  }

  const placed = new Set<string | null>();

  for (const { cellId, severity, isSynthetic } of results) {
    if (severity === "error" && isSynthetic !== true) {
      placed.add(cellId);
    }
  }
  // An error in the code around a cell follows from one in the cell, when it has any.
  return results.filter(
    ({ cellId, isSynthetic }) => isSynthetic !== true || !placed.has(cellId),
  );
}

/**
 * Converts parsed compiler diagnostics into deduplicated per-cell `Graph.Diagnostic` lists,
 * whose errors come before their warnings.
 */
export function toGraphDiagnostics(
  parsed: ReadonlyArray<ParsedDiagnostic>,
  partsById: ReadonlyMap<string, Codegen.Part>,
): Map<string, Array<Graph.Diagnostic>> {
  const byCell = new Map<string, Array<Graph.Diagnostic>>();
  const seenByCell = new Map<string, Set<string>>();

  for (const item of parsed) {
    if (item.cellId === null) {
      continue;
    }
    const part = partsById.get(item.cellId);
    const siteRange =
      item.siteOverride !== undefined
        ? part?.cell.sites.get(item.siteOverride)
        : undefined;
    let range: Graph.Range | null = siteRange ?? null;

    if (range === null) {
      const sourceLine = part?.code.split("\n")[item.line];

      if (sourceLine !== undefined) {
        const startChar = item.col;
        const token = /^(?:\w+|[^\w\s]+)/.exec(sourceLine.slice(startChar))?.[0];

        range = {
          start: { line: item.line, character: startChar },
          end: {
            line: item.line,
            character: startChar + Math.max(1, token?.length ?? 1),
          },
        };
      }
    }

    const message = item.message.charAt(0).toUpperCase() + item.message.slice(1);
    const dedupKey = `${item.severity}:${String(range?.start.line ?? item.line)}:${message}`;
    const seen = seenByCell.get(item.cellId) ?? new Set<string>();

    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    seenByCell.set(item.cellId, seen);

    const diag: Graph.Diagnostic = {
      source: "mojo",
      kind: "compile-error",
      severity: item.severity,
      message,
      range,
      related: item.notes.map((n) => ({
        cell_id: Protocol.Schemas.CellId.make(n.cellId ?? item.cellId ?? ""),
        range: null,
        message: n.message,
      })),
    };
    const list = byCell.get(item.cellId) ?? [];

    list.push(diag);
    byCell.set(item.cellId, list);
  }
  for (const list of byCell.values()) {
    list.sort(
      (a, b) => Number(b.severity === "error") - Number(a.severity === "error"),
    );
  }

  return byCell;
}
