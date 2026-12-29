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
  readonly notes: ReadonlyArray<{
    readonly cellId: string | null;
    readonly message: string;
  }>;
}

const BORROWED_VIEW_REASON =
  "across cells because it holds a borrowed view or pointer. Copy it to an owning value (such as List(...) or String(...)) instead.";

function unmangle(message: string): string {
  return message
    .replaceAll(/\b__mori_[pm]_\d+_/g, "")
    .replaceAll(/\b__mori_v_/g, "")
    .replaceAll(/\b__mori_u_[0-9a-f]+\./g, "");
}

/** Converts a 1-based UTF-8 byte column into a 0-based UTF-16 character index. */
function utf16Column(lineText: string, byteColumn: number): number {
  const bytes = Buffer.from(lineText).subarray(0, Math.max(0, byteColumn - 1));

  return bytes.toString("utf8").length;
}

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

/**
 * Parses Mojo JSON diagnostics, resolving instantiation note chains and translating
 * anchor-origin store rejections and private/moved-away name references.
 */
export function parseDiagnostics(
  stderr: string,
  srcPath: string,
  unit: Codegen.GeneratedUnit,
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
    const rawCol = d?.location?.column ?? 0;
    const isOurFile = d?.file === undefined || d.file === srcPath;
    const origin = isOurFile ? unit.lineMap.get(rawLine) : undefined;

    entries.push({
      severity,
      message,
      file: d?.file,
      text: d?.text ?? "",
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
        col: 1,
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
        col: 1,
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
          ? Math.max(1, frame.rawCol - frame.origin.indentCols)
          : Math.max(1, frame.rawCol),
        message: isReturn
          ? "Cannot return a borrowed view or iterator of a cell variable from a function. Copy it to an owning value (such as String(...) or List(...)) instead."
          : "Cannot keep a borrowed view or iterator of a cell variable across cells. Copy it to an owning value (such as String(...) or List(...)) instead.",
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

    const cleanedMessage = unmangle(message);
    const attachedNotes = notes
      .filter((n) => !isBoilerplateNote(n.message) && n.message !== message)
      .flatMap((n) =>
        n.origin !== undefined
          ? [{ cellId: n.origin.cellId, message: unmangle(n.message) }]
          : [],
      );

    results.push({
      cellId: bestOrigin?.cellId ?? null,
      severity: head.severity,
      line: bestOrigin ? bestOrigin.cellLine : Math.max(0, head.rawLine - 1),
      col: bestOrigin
        ? Math.max(1, bestCol - bestOrigin.indentCols)
        : Math.max(1, head.rawCol),
      message: cleanedMessage,
      notes: attachedNotes,
    });
  }

  return results;
}

/** Converts parsed compiler diagnostics into deduplicated per-cell `Graph.Diagnostic` lists. */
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
        const startChar = utf16Column(sourceLine, item.col);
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

  return byCell;
}
