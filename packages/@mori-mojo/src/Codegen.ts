/**
 * Generates one Mojo compilation unit from a document's cells.
 *
 * Pipeline:
 * 1. {@link orderCells} sorts cells topologically while keeping document order on ties.
 * 2. {@link collectSymbols} assigns stable slots, transitive declaration hashes, and
 *    per-cell rename maps for module-level private `_` declarations.
 * 3. {@link analyzeClosures} inspects `def` free reads via `Reader.read` to decide which
 *    functions stay nested, which variables store early for same-cell closures, and which
 *    upstream variables require `mori_require` pre-checks.
 * 4. {@link emitCell} emits each cell using {@link LineEmitter} helpers, nesting only
 *    cells that introduce variables or closure functions and anchoring borrows to
 *    move-only `MoriAnchor` values dropped before `mori_store`.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import * as Reader from "./Reader.ts";
import * as Mangle from "./internal/mangle.ts";

export type Part = Cells.Part<Reader.Cell>;

/** One live variable slot assigned during code generation. */
export interface SlotSpec {
  readonly slot: number;
  readonly cellId: string;
  readonly name: string;
  readonly typeHash: bigint;
  readonly liveKind: "int" | "float" | "bool" | "string" | null;
}

/** Maps a 1-based line in the generated source back to its originating cell. */
export interface LineOrigin {
  readonly cellId: string;
  /** 0-based line index inside the cell. */
  readonly cellLine: number;
  /** How many columns further right the code is than in the cell. */
  readonly indentCols: number;
  /** True for generated scaffolding lines (warnings filtered, errors still attributed). */
  readonly synthetic?: boolean | undefined;
  /** When this line stores a variable via `mori_store`, names that variable for borrow-error mapping. */
  readonly storeVar?: string | undefined;
}

/** One generated Mojo compilation unit ready for `mojo build --emit object`. */
export interface GeneratedUnit {
  readonly unitKey: string;
  readonly source: string;
  readonly orderedIds: ReadonlyArray<string>;
  readonly slots: ReadonlyMap<string, SlotSpec>;
  readonly cellSlots: ReadonlyMap<string, ReadonlyArray<SlotSpec>>;
  readonly cellSymbols: ReadonlyMap<string, string>;
  readonly readSymbols: ReadonlyMap<string, string>;
  readonly liveAssignSymbols: ReadonlyMap<string, string>;
  readonly lineMap: ReadonlyMap<number, LineOrigin>;
  readonly declHashes: ReadonlyMap<string, string>;
  /** Private `_` names defined by cells in this unit (name -> owning cell id). */
  readonly privateOwners: ReadonlyMap<string, string>;
  /** Top-level `var` names moved away inside their defining cell (name -> owning cell id). */
  readonly movedOwners: ReadonlyMap<string, string>;
}

export interface GenerateOptions {
  readonly exportCells: ReadonlySet<string>;
  readonly slotRegistry: Map<string, number>;
  readonly extraNeeds?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  readonly workspaceHashes?: ReadonlyMap<string, string> | undefined;
}

const STATEMENT_STARTERS = new Set(
  "if elif else for while with try except finally match pass raise return break continue del assert comptime var let ref def fn struct trait import from print".split(
    " ",
  ),
);

const hash63Mask = (1n << 63n) - 1n;
const UNIT_PLACEHOLDER = "__MORI_UNIT__";

function hash63(text: string): bigint {
  const digest = NodeCrypto.createHash("sha256").update(text).digest();
  const value = digest.readBigUInt64LE(0) & hash63Mask;

  return value === 0n ? 1n : value;
}

/** Replaces each match of `head`, with the parameters in brackets that follow it. */
function replaceType(text: string, head: RegExp, by: string): string {
  let result = "";
  let rest = text;

  for (let found = head.exec(rest); found !== null; found = head.exec(rest)) {
    let end = found.index + found[0].length;

    if (rest[end] === "[") {
      let depth = 0;

      do {
        depth += rest[end] === "[" ? 1 : rest[end] === "]" ? -1 : 0;
        end += 1;
      } while (depth > 0 && end < rest.length);
    }
    result += rest.slice(0, found.index) + by;
    rest = rest.slice(end);
  }

  return result + rest;
}

/** Formats Mojo's `reflect[T].name()` into the type spelling a person writes. */
export function formatPrettyType(raw: string): string {
  let s = replaceType(raw.trim(), /, std\.hash\.hasher\.DefaultHashBuilder/, "");

  s = replaceType(s, /\bstd\.(?:\w+\.)*_\w+Range\b/, "range");
  // Other private types of the library, such as what `enumerate` returns.
  s = replaceType(s, /\bstd\.(?:\w+\.)*_\w+/, "object");

  s = s.replaceAll("SIMD[DType.int, 1]", "Int");
  s = s.replaceAll("SIMD[DType.int64, 1]", "Int64");
  s = s.replaceAll("SIMD[DType.int32, 1]", "Int32");
  s = s.replaceAll("SIMD[DType.int16, 1]", "Int16");
  s = s.replaceAll("SIMD[DType.int8, 1]", "Int8");
  s = s.replaceAll("SIMD[DType.uint, 1]", "UInt");
  s = s.replaceAll("SIMD[DType.uint64, 1]", "UInt64");
  s = s.replaceAll("SIMD[DType.uint32, 1]", "UInt32");
  s = s.replaceAll("SIMD[DType.uint16, 1]", "UInt16");
  s = s.replaceAll("SIMD[DType.uint8, 1]", "UInt8");
  s = s.replaceAll("SIMD[DType.float64, 1]", "Float64");
  s = s.replaceAll("SIMD[DType.float32, 1]", "Float32");
  s = s.replaceAll("SIMD[DType.float16, 1]", "Float16");
  s = s.replaceAll(/\b(\d+)\s*:\s*Int\b/g, "$1");
  s = s.replaceAll(/\bstd\.(?:[a-z_]\w*\.)*(?=[A-Za-z])/g, "");

  // The types in a pack that the compiler does not name, such as those of a `Variant`.
  s = s.replaceAll(/\[<unprintable>(?:, \{\})?\]/g, "");

  return Mangle.unmangle(s);
}

/**
 * Orders cells topologically by dependencies, keeping document order on ties.
 *
 * With `roots`, the order holds those cells and what they need.
 */
export function orderCells(
  parts: ReadonlyArray<Part>,
  extraNeeds?: ReadonlyMap<string, ReadonlySet<string>>,
  roots: ReadonlyArray<string> = parts.map(({ id }) => id),
): Array<Part> {
  const owner = new Map<string, string>();
  const wildcardOwners: Array<string> = [];

  for (const part of parts) {
    if (part.cell.hasWildcardImport) {
      wildcardOwners.push(part.id);
    }
    for (const def of part.cell.defs) {
      if (!owner.has(def)) {
        owner.set(def, part.id);
      }
    }
  }
  const byId = new Map(parts.map((part) => [part.id, part]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: Array<Part> = [];

  const visit = (id: string) => {
    if (visited.has(id) || visiting.has(id)) {
      return;
    }
    const part = byId.get(id);

    if (part === undefined) {
      return;
    }
    visiting.add(id);
    let hasUnresolvedRead = false;

    for (const read of part.cell.reads) {
      const from = owner.get(read);

      if (from !== undefined && from !== id) {
        visit(from);
      } else if (from === undefined) {
        hasUnresolvedRead = true;
      }
    }
    if (hasUnresolvedRead) {
      for (const wcId of wildcardOwners) {
        if (wcId !== id) {
          visit(wcId);
        }
      }
    }
    for (const need of extraNeeds?.get(id) ?? []) {
      if (need !== id) {
        visit(need);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(part);
  };

  roots.forEach(visit);

  return ordered;
}

/** Whether `stmt` is a bare expression whose value should become the cell's text output. */
function isTrailingExpression(stmt: Reader.Statement): boolean {
  if (stmt.kind !== "stmt") {
    return false;
  }
  const trimmed = stmt.code.trim();

  if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("@")) {
    return false;
  }
  const firstWord = /^([A-Za-z_]\w*)\b/.exec(trimmed)?.[1];

  if (firstWord !== undefined && STATEMENT_STARTERS.has(firstWord)) {
    return false;
  }
  // Reject assignments at bracket depth 0 (`x = 1`, `x += 1`), while allowing `==`, `!=`, `<=`, `>=`.
  let depth = 0;
  let inStr: string | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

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
      while (i < trimmed.length && trimmed[i] !== "\n") {
        i += 1;
      }
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === "=") {
      const prev = trimmed[i - 1] ?? "";
      const next = trimmed[i + 1] ?? "";

      if (
        next !== "=" &&
        prev !== "=" &&
        prev !== "!" &&
        prev !== "<" &&
        prev !== ">"
      ) {
        return false;
      }
    } else if (depth === 0 && ch === "\n") {
      return false;
    }
  }

  return true;
}

/** Resolves the Mojo type and runtime helper call for a `mori.live(...)` declaration. */
function liveBindingOf(
  cell: Reader.Cell,
  name: string,
  stmtCode?: string,
): {
  readonly kind: "int" | "float" | "bool" | "string";
  readonly expr: (slot: number) => string;
} | null {
  const declared: Graph.Declared | undefined =
    cell.form?.kind === "live" && cell.form.name === name
      ? { ...cell.form, read: false }
      : cell.lives.find((entry) => entry.name === name);

  if (declared === undefined || declared.problem !== null) {
    return null;
  }
  const { control, value } = declared;

  if (control.kind === "boolean" && typeof value === "boolean") {
    return {
      kind: "bool",
      expr: (slot) =>
        `mori_live_bool(ctx, ${String(slot)}, ${value ? "True" : "False"})`,
    };
  }
  if (control.kind === "text" && typeof value === "string") {
    return {
      kind: "string",
      expr: (slot) =>
        `mori_live_str(ctx, ${String(slot)}, String(${JSON.stringify(value)}))`,
    };
  }
  if (control.kind === "number" && typeof value === "number") {
    let isFloat = control.continuous === true || !Number.isInteger(value);

    if (stmtCode !== undefined) {
      const eqIdx = stmtCode.indexOf("=");
      const lhs = eqIdx >= 0 ? stmtCode.slice(0, eqIdx) : "";
      const annotMatch = /:\s*([A-Za-z_]\w*)/.exec(lhs)?.[1];

      if (
        annotMatch === "Float64" ||
        annotMatch === "Float32" ||
        annotMatch === "Float16"
      ) {
        isFloat = true;
      } else if (annotMatch === "Int" || annotMatch === "Int64") {
        isFloat = false;
      } else if (!isFloat) {
        const callStart = stmtCode.indexOf("mori.live(");
        const callArgs =
          callStart >= 0
            ? stmtCode
                .slice(callStart + "mori.live(".length)
                .replaceAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "")
            : "";

        if (/\d\.\d|\d[eE][+-]?\d/.test(callArgs)) {
          isFloat = true;
        }
      }
    }

    return isFloat
      ? {
          kind: "float",
          expr: (slot) =>
            `mori_live_f64(ctx, ${String(slot)}, Float64(${String(value)}))`,
        }
      : {
          kind: "int",
          expr: (slot) =>
            `mori_live_i64(ctx, ${String(slot)}, ${String(Math.trunc(value))})`,
        };
  }

  return null;
}

function syntheticOrigin(cellId: string, cellLine = 0, storeVar?: string): LineOrigin {
  return {
    cellId,
    cellLine,
    indentCols: 0,
    synthetic: true,
    ...(storeVar !== undefined && { storeVar }),
  };
}

/** Symbol ownership, slots, hashes, and module-level private declaration renames. */
interface SymbolTable {
  readonly varOwner: Map<string, string>;
  readonly declOwner: Map<string, string>;
  readonly privateOwners: Map<string, string>;
  readonly movedOwners: Map<string, string>;
  readonly privateVarNamesByCell: Map<string, Set<string>>;
  readonly declHashes: Map<string, string>;
  readonly slots: Map<string, SlotSpec>;
  readonly cellSlots: Map<string, Array<SlotSpec>>;
}

function collectSymbols(
  ordered: ReadonlyArray<Part>,
  slotRegistry: Map<string, number>,
  workspaceHashes?: ReadonlyMap<string, string>,
): SymbolTable {
  let nextSlot = 0;

  for (const s of slotRegistry.values()) {
    if (s >= nextSlot) {
      nextSlot = s + 1;
    }
  }
  const varOwner = new Map<string, string>();
  const declOwner = new Map<string, string>();
  const privateOwners = new Map<string, string>();
  const movedOwners = new Map<string, string>();
  const privateVarNamesByCell = new Map<string, Set<string>>();

  for (const part of ordered) {
    const privVars = new Set<string>();
    const publicVarSet = new Set(part.cell.varDefs);

    for (const v of part.cell.varDefs) {
      if (!v.startsWith("_") && !varOwner.has(v)) {
        varOwner.set(v, part.id);
        if (!slotRegistry.has(v)) {
          slotRegistry.set(v, nextSlot++);
        }
      }
    }
    for (const d of part.cell.declDefs) {
      if (!d.startsWith("_") && !declOwner.has(d)) {
        declOwner.set(d, part.id);
      }
    }
    for (const stmt of part.cell.statements) {
      if (
        stmt.kind === "var" ||
        stmt.kind === "live" ||
        stmt.kind === "def" ||
        stmt.kind === "struct" ||
        stmt.kind === "trait" ||
        stmt.kind === "comptime"
      ) {
        for (const n of stmt.names) {
          if (Mangle.isCellPrivateName(n)) {
            if (!privateOwners.has(n)) {
              privateOwners.set(n, part.id);
            }
            if (stmt.kind === "var" || stmt.kind === "live") {
              privVars.add(n);
            }
          } else if (
            stmt.kind === "var" &&
            !n.startsWith("_") &&
            !publicVarSet.has(n)
          ) {
            if (!movedOwners.has(n)) {
              movedOwners.set(n, part.id);
            }
          }
        }
      }
    }
    privateVarNamesByCell.set(part.id, privVars);
  }

  // Transitive declaration hash per cell, folding workspace hashes for imported modules.
  const declHashes = new Map<string, string>();
  const codeById = new Map(ordered.map((p) => [p.id, p.code]));
  const cellById = new Map(ordered.map((p) => [p.id, p.cell]));
  const ownerAll = new Map<string, string>([...declOwner, ...varOwner]);

  const computeHash = (id: string, seen = new Set<string>()): string => {
    const cached = declHashes.get(id);

    if (cached !== undefined) {
      return cached;
    }
    if (seen.has(id)) {
      return "";
    }
    seen.add(id);
    const cell = cellById.get(id);
    const pieces = [codeById.get(id) ?? "", workspaceHashes?.get(id) ?? ""];

    for (const r of cell?.reads ?? []) {
      const from = ownerAll.get(r);

      if (from !== undefined && from !== id) {
        pieces.push(computeHash(from, seen));
      }
    }
    const hasUnresolvedRead = (cell?.reads ?? []).some((r) => !ownerAll.has(r));

    if (hasUnresolvedRead) {
      for (const other of ordered) {
        if (
          other.id !== id &&
          other.cell.hasWildcardImport &&
          (workspaceHashes?.get(other.id) ?? "") !== ""
        ) {
          pieces.push(computeHash(other.id, seen));
        }
      }
    }
    const h = Mangle.shortHash(pieces.join("\0"));

    declHashes.set(id, h);

    return h;
  };

  for (const part of ordered) {
    computeHash(part.id);
  }

  const slots = new Map<string, SlotSpec>();
  const cellSlots = new Map<string, Array<SlotSpec>>();

  for (const part of ordered) {
    const list: Array<SlotSpec> = [];

    for (const v of part.cell.varDefs) {
      if (v.startsWith("_") || varOwner.get(v) !== part.id) {
        continue;
      }
      const slot = slotRegistry.get(v);

      if (slot === undefined) {
        continue;
      }
      const liveStmt = part.cell.statements.find(
        (s) => s.kind === "live" && s.name === v,
      );
      const liveInfo = liveBindingOf(part.cell, v, liveStmt?.code);
      const spec: SlotSpec = {
        slot,
        cellId: part.id,
        name: v,
        typeHash: hash63(`${part.id}:${v}:${declHashes.get(part.id) ?? ""}`),
        liveKind: liveInfo?.kind ?? null,
      };

      slots.set(v, spec);
      list.push(spec);
    }
    cellSlots.set(part.id, list);
  }

  return {
    varOwner,
    declOwner,
    privateOwners,
    movedOwners,
    privateVarNamesByCell,
    declHashes,
    slots,
    cellSlots,
  };
}

/** Closure analysis result: which functions borrow variables and which variables store early. */
interface ClosureAnalysis {
  readonly defFreeReads: Map<string, ReadonlyArray<string>>;
  readonly closureDefs: Set<string>;
  readonly nonRaisingVarReads: Map<string, Set<string>>;
  readonly earlyStoreVarsByCell: Map<string, Set<string>>;
  /** Module-level private declarations (`def`, `struct`, `trait`, `comptime`) renamed per cell. */
  readonly cellModuleRenames: Map<string, Map<string, string>>;
}

function analyzeClosures(
  ordered: ReadonlyArray<Part>,
  symbols: SymbolTable,
): ClosureAnalysis {
  const defFreeReads = new Map<string, ReadonlyArray<string>>();

  for (const part of ordered) {
    for (const stmt of part.cell.statements) {
      if (stmt.kind === "def" && stmt.name !== null) {
        defFreeReads.set(`${part.id}:${stmt.name}`, Reader.read(stmt.code).reads);
      }
    }
  }

  const closureDefs = new Set<string>();
  const closureVarReads = new Map<string, Set<string>>();
  const nonRaisingVarReads = new Map<string, Set<string>>();
  const earlyStoreVarsByCell = new Map<string, Set<string>>();

  for (let changed = true; changed;) {
    changed = false;
    for (const part of ordered) {
      const ownVarSet = new Set(part.cell.varDefs);
      const privVars = symbols.privateVarNamesByCell.get(part.id) ?? new Set<string>();

      for (const stmt of part.cell.statements) {
        if (stmt.kind !== "def" || stmt.name === null) {
          continue;
        }
        const defKey = `${part.id}:${stmt.name}`;
        const freeReads = defFreeReads.get(defKey) ?? [];
        const targetKey = Mangle.isCellPrivateName(stmt.name) ? defKey : stmt.name;
        const raises = Mangle.defHeaderRaises(stmt.code);
        const vars = closureVarReads.get(targetKey) ?? new Set<string>();
        const nrVars = nonRaisingVarReads.get(targetKey) ?? new Set<string>();
        const before = vars.size;
        const beforeNr = nrVars.size;
        let isClosure = false;

        for (const r of freeReads) {
          if (symbols.varOwner.has(r)) {
            vars.add(r);
            if (!raises) {
              nrVars.add(r);
            }
            isClosure = true;
            if (ownVarSet.has(r) && symbols.varOwner.get(r) === part.id) {
              const set = earlyStoreVarsByCell.get(part.id) ?? new Set<string>();

              set.add(r);
              earlyStoreVarsByCell.set(part.id, set);
            }
          }
          if (Mangle.isCellPrivateName(stmt.name) && privVars.has(r)) {
            isClosure = true;
          }
          const calleeKey = Mangle.isCellPrivateName(r) ? `${part.id}:${r}` : r;

          if (closureDefs.has(calleeKey)) {
            isClosure = true;
          }
          for (const nested of closureVarReads.get(calleeKey) ?? []) {
            vars.add(nested);
          }
          for (const nested of nonRaisingVarReads.get(calleeKey) ?? []) {
            nrVars.add(nested);
          }
        }

        if (isClosure && !closureDefs.has(targetKey)) {
          closureDefs.add(targetKey);
          changed = true;
        }
        if (vars.size !== before) {
          closureVarReads.set(targetKey, vars);
          changed = true;
        }
        if (nrVars.size !== beforeNr) {
          nonRaisingVarReads.set(targetKey, nrVars);
          changed = true;
        }
      }
    }
  }

  // Module-level private declarations (`struct`, `trait`, `comptime`, and non-closure `def`)
  // get a name of their own when another cell uses the same one. Private `var`s and nested
  // closure `def`s live in the scope of their cell and keep their names.
  const cellModuleRenames = new Map<string, Map<string, string>>();
  const holders = new Map<string, number>();

  for (const { cell } of ordered) {
    for (const name of new Set(cell.statements.flatMap(({ names }) => names))) {
      holders.set(name, (holders.get(name) ?? 0) + 1);
    }
  }

  for (let idx = 0; idx < ordered.length; idx++) {
    const part = ordered[idx];
    const renames = new Map<string, string>();

    for (const stmt of part.cell.statements) {
      const isModuleDecl =
        stmt.kind === "struct" ||
        stmt.kind === "trait" ||
        stmt.kind === "comptime" ||
        (stmt.kind === "def" &&
          stmt.name !== null &&
          !closureDefs.has(
            Mangle.isCellPrivateName(stmt.name) ? `${part.id}:${stmt.name}` : stmt.name,
          ));

      if (!isModuleDecl) {
        continue;
      }
      for (const n of stmt.names) {
        if (Mangle.isCellPrivateName(n) && (holders.get(n) ?? 0) > 1) {
          renames.set(n, `__mori_p_${String(idx)}_${n}`);
        }
      }
    }
    cellModuleRenames.set(part.id, renames);
  }

  return {
    defFreeReads,
    closureDefs,
    nonRaisingVarReads,
    earlyStoreVarsByCell,
    cellModuleRenames,
  };
}

/** Line buffer with shared helpers for statements, slot stores, and exported wrappers. */
class LineEmitter {
  readonly lines: Array<string> = [];
  readonly lineMap = new Map<number, LineOrigin>();

  line(text: string, origin?: LineOrigin): void {
    this.lines.push(text);
    if (origin !== undefined) {
      this.lineMap.set(this.lines.length, origin);
    }
  }

  /** Emits a multi-line user statement while preserving raw triple-quoted string interiors. */
  emitStatement(
    cellId: string,
    stmt: Reader.Statement,
    code: string,
    indent: string,
  ): void {
    const stmtLines = code.split("\n");

    for (let k = 0; k < stmtLines.length; k++) {
      const cellLine = stmt.startLine + k;
      const isRaw = stmt.rawLines.has(cellLine);

      this.line(isRaw ? stmtLines[k] : indent + stmtLines[k], {
        cellId,
        cellLine,
        indentCols: (isRaw ? 0 : indent.length) - (k === 0 ? stmt.startCol : 0),
      });
    }
  }

  /** Emits `comptime __T`, `comptime __H`, `mori_store`, and optional mutable re-borrow. */
  emitStore(
    cellId: string,
    indent: string,
    spec: SlotSpec,
    valueExpr: string,
    siteLine: number,
    reborrowMutable: boolean,
  ): void {
    const alias = Mangle.safeAlias(spec.name);
    const syn = syntheticOrigin(cellId, siteLine);

    this.line(`${indent}comptime __T_${alias} = type_of(${valueExpr})`, syn);
    this.line(`${indent}comptime __H_${alias} = ${spec.typeHash.toString()}`, syn);
    this.line(
      `${indent}mori_store[${JSON.stringify(spec.name)}](ctx, ${String(spec.slot)}, __H_${alias}, ${valueExpr}^)`,
      syntheticOrigin(cellId, siteLine, spec.name),
    );
    if (reborrowMutable) {
      this.line(
        `${indent}ref ${Mangle.mojoRef(spec.name)} = mori_get_mut[__T_${alias}, origin_of(__mori_self_anchor)](ctx, ${String(spec.slot)}, __H_${alias}, ${JSON.stringify(spec.name)})`,
        syn,
      );
    }
  }

  /** Emits an `@export` C-ABI wrapper with `try`/`except` error forwarding. */
  emitExportedWrapper(
    cellId: string,
    indent: string,
    exportSym: string,
    fnName: string,
    bodyLines: ReadonlyArray<{ readonly text: string; readonly storeVar?: string }>,
    siteLine = 0,
  ): void {
    const syn = syntheticOrigin(cellId, siteLine);

    this.line(`${indent}@export("${exportSym}")`, syn);
    this.line(`${indent}def ${fnName}(ctx: Int) abi(.c) -> Int:`, syn);
    this.line(`${indent} try:`, syn);
    for (const line of bodyLines) {
      this.line(
        `${indent}  ${line.text}`,
        line.storeVar !== undefined
          ? syntheticOrigin(cellId, siteLine, line.storeVar)
          : syn,
      );
    }
    this.line(`${indent}  return 0`, syn);
    this.line(`${indent} except e:`, syn);
    this.line(`${indent}  mori_error(ctx, String(e))`, syn);
    this.line(`${indent}  return -1`, syn);
  }
}

interface EmitContext {
  readonly ordered: ReadonlyArray<Part>;
  readonly exportCells: ReadonlySet<string>;
  readonly symbols: SymbolTable;
  readonly closures: ClosureAnalysis;
  readonly out: LineEmitter;
  readonly availableVars: Set<string>;
  readonly rawCellSymbols: Map<string, string>;
  readonly rawReadSymbols: Map<string, string>;
  readonly rawLiveSymbols: Map<string, string>;
}

/** Emits one cell in Pass 3 and recurses to emit remaining cells. */
function emitCell(ctx: EmitContext, idx: number, depth: number): void {
  if (idx >= ctx.ordered.length) {
    return;
  }
  const part = ctx.ordered[idx];
  const ind = " ".repeat(depth);
  const ind1 = " ".repeat(depth + 1);
  const tag = Mangle.sanitizeTag(part.id);
  const fnName = `__mori_cell_${String(idx)}_${tag}`;
  const entryName = `__mori_entry_${String(idx)}_${tag}`;
  const cellTag = Mangle.shortHash(part.id);
  const renames =
    ctx.closures.cellModuleRenames.get(part.id) ?? new Map<string, string>();
  const ownSlots = ctx.symbols.cellSlots.get(part.id) ?? [];
  const ownSlotByName = new Map(ownSlots.map((spec) => [spec.name, spec]));
  const earlyVars = ctx.closures.earlyStoreVarsByCell.get(part.id) ?? new Set<string>();

  const bodyStmts = part.cell.statements.filter((stmt) => {
    if (stmt.kind === "var" || stmt.kind === "live" || stmt.kind === "stmt") {
      return true;
    }
    if (stmt.kind === "def" && stmt.name !== null) {
      const key = Mangle.isCellPrivateName(stmt.name)
        ? `${part.id}:${stmt.name}`
        : stmt.name;

      return ctx.closures.closureDefs.has(key);
    }

    return false;
  });
  const hasClosureDefs = bodyStmts.some((stmt) => stmt.kind === "def");
  const introducesScope = ownSlots.length > 0 || hasClosureDefs;

  // Declaration-only cell: no body and no variables -> no nesting, tiny no-op export.
  if (bodyStmts.length === 0 && !introducesScope) {
    if (ctx.exportCells.has(part.id)) {
      const sym = `${UNIT_PLACEHOLDER}_c${cellTag}`;

      ctx.rawCellSymbols.set(part.id, sym);
      ctx.out.line(`# --- cell: ${part.id} ---`, syntheticOrigin(part.id));
      ctx.out.line(`${ind}@export("${sym}")`, syntheticOrigin(part.id));
      ctx.out.line(
        `${ind}def ${entryName}(ctx: Int) abi(.c) -> Int:`,
        syntheticOrigin(part.id),
      );
      ctx.out.line(`${ind1}return 0`, syntheticOrigin(part.id));
    }
    emitCell(ctx, idx + 1, depth);

    return;
  }

  ctx.out.line(`# --- cell: ${part.id} ---`, syntheticOrigin(part.id));
  ctx.out.line(`${ind}def ${fnName}(ctx: Int) raises:`, syntheticOrigin(part.id));

  // Collect direct upstream borrows and transitive non-raising `mori_require` checks.
  const directReads = new Set<string>();
  const indirectRequires = new Set<string>();

  for (const stmt of bodyStmts) {
    if (stmt.kind === "def") {
      continue;
    }
    for (const r of stmt.reads) {
      if (ctx.availableVars.has(r) && !part.cell.varDefs.includes(r)) {
        directReads.add(r);
      }
      const calleeKey = Mangle.isCellPrivateName(r) ? `${part.id}:${r}` : r;

      for (const cv of ctx.closures.nonRaisingVarReads.get(calleeKey) ?? []) {
        if (
          ctx.availableVars.has(cv) &&
          ctx.symbols.varOwner.get(cv) !== part.id &&
          !directReads.has(cv)
        ) {
          indirectRequires.add(cv);
        }
      }
    }
  }

  const needsUpstreamAnchor = directReads.size > 0;
  const needsSelfAnchor = earlyVars.size > 0;

  if (needsUpstreamAnchor) {
    ctx.out.line(`${ind1}var __mori_anchor = MoriAnchor()`, syntheticOrigin(part.id));
  }
  if (needsSelfAnchor) {
    ctx.out.line(
      `${ind1}var __mori_self_anchor = MoriAnchor()`,
      syntheticOrigin(part.id),
    );
  }
  for (const v of directReads) {
    const info = ctx.symbols.slots.get(v);

    if (info !== undefined) {
      const alias = Mangle.safeAlias(v);

      ctx.out.line(
        `${ind1}ref ${Mangle.mojoRef(v)} = mori_get[__T_${alias}, origin_of(__mori_anchor)](ctx, ${String(info.slot)}, __H_${alias}, ${JSON.stringify(v)})`,
        syntheticOrigin(part.id),
      );
    }
  }
  for (const v of indirectRequires) {
    if (directReads.has(v)) {
      continue;
    }
    const info = ctx.symbols.slots.get(v);

    if (info !== undefined) {
      const alias = Mangle.safeAlias(v);

      ctx.out.line(
        `${ind1}mori_require(ctx, ${String(info.slot)}, __H_${alias}, ${JSON.stringify(v)})`,
        syntheticOrigin(part.id),
      );
    }
  }

  const earlyStored = new Set<string>();

  for (let sIdx = 0; sIdx < bodyStmts.length; sIdx++) {
    const stmt = bodyStmts[sIdx];
    const isLast = sIdx === bodyStmts.length - 1;
    const rewritten = Mangle.renameIdentifiers(stmt.code, renames);

    if (stmt.kind === "def" && stmt.name !== null) {
      const raises = Mangle.defHeaderRaises(rewritten);
      const helper = raises ? "mori_get" : "mori_get_checked";
      const refLines: Array<string> = [];
      const freeReads = ctx.closures.defFreeReads.get(`${part.id}:${stmt.name}`) ?? [];

      for (const r of freeReads) {
        if (ctx.availableVars.has(r)) {
          const info = ctx.symbols.slots.get(r);

          if (info !== undefined) {
            const alias = Mangle.safeAlias(r);

            refLines.push(
              `ref ${Mangle.mojoRef(r)} = ${helper}[__T_${alias}, origin_of(__mori_anchor)](mori_ctx(), ${String(info.slot)}, __H_${alias}, ${JSON.stringify(r)})`,
            );
          }
        }
      }
      // Give each closure `def` that borrows variables its own local `MoriAnchor` so returning
      // any view or iterator (including `StaticString` coercion) fails to compile.
      const injected =
        refLines.length > 0 ? ["var __mori_anchor = MoriAnchor()", ...refLines] : [];

      for (const line of Mangle.injectRefsIntoDef(stmt, rewritten, injected, ind1)) {
        ctx.out.line(
          line.text,
          line.cellLine !== null
            ? { cellId: part.id, cellLine: line.cellLine, indentCols: line.indentCols }
            : syntheticOrigin(part.id, stmt.startLine),
        );
      }
    } else if (stmt.kind === "live" && stmt.name !== null) {
      const info = ownSlotByName.get(stmt.name);
      const live = liveBindingOf(part.cell, stmt.name, stmt.code);

      if (info !== undefined && live !== null) {
        const isEarly = earlyVars.has(stmt.name);
        const alias = Mangle.safeAlias(stmt.name);
        const varName = isEarly ? `__mori_v_${alias}` : Mangle.mojoRef(stmt.name);

        ctx.out.line(`${ind1}var ${varName} = ${live.expr(info.slot)}`, {
          cellId: part.id,
          cellLine: stmt.startLine,
          indentCols: ind1.length,
        });
        if (isEarly) {
          ctx.out.emitStore(part.id, ind1, info, varName, stmt.startLine, true);
          earlyStored.add(info.name);
          ctx.availableVars.add(info.name);
        }
      } else {
        ctx.out.emitStatement(part.id, stmt, rewritten, ind1);
      }
    } else if (
      stmt.kind === "var" &&
      stmt.names.some((n) => earlyVars.has(n) && ownSlotByName.has(n))
    ) {
      const earlyTargets = stmt.names.filter(
        (n) => earlyVars.has(n) && ownSlotByName.has(n),
      );
      const targetRenames = new Map(
        earlyTargets.map((n) => [n, `__mori_v_${Mangle.safeAlias(n)}`] as const),
      );
      const declCode = Mangle.renameVarDeclarationTargets(rewritten, targetRenames);

      ctx.out.emitStatement(part.id, stmt, declCode, ind1);
      for (const n of earlyTargets) {
        const info = ownSlotByName.get(n);

        if (info !== undefined) {
          const tmpName = `__mori_v_${Mangle.safeAlias(n)}`;

          ctx.out.emitStore(part.id, ind1, info, tmpName, stmt.startLine, true);
          earlyStored.add(info.name);
          ctx.availableVars.add(info.name);
        }
      }
    } else if (isLast && isTrailingExpression(stmt)) {
      ctx.out.line(`${ind1}mori_show(ctx, (`, syntheticOrigin(part.id, stmt.startLine));
      ctx.out.emitStatement(part.id, stmt, rewritten, `${ind1} `);
      ctx.out.line(`${ind1}))`, syntheticOrigin(part.id, stmt.endLine));
    } else {
      ctx.out.emitStatement(part.id, stmt, rewritten, ind1);
    }
  }

  // Drop origin anchors before storing remaining slots so Mojo's borrow checker rejects
  // every escaping view, slice, pointer, or iterator (direct or nested inside structs/containers).
  const remainingSlots = ownSlots.filter((info) => !earlyStored.has(info.name));

  if (needsUpstreamAnchor && remainingSlots.length > 0) {
    ctx.out.line(`${ind1}mori_drop_anchor(__mori_anchor^)`, syntheticOrigin(part.id));
  }
  if (needsSelfAnchor) {
    ctx.out.line(
      `${ind1}mori_drop_anchor(__mori_self_anchor^)`,
      syntheticOrigin(part.id),
    );
  }
  for (const info of ownSlots) {
    if (!earlyStored.has(info.name)) {
      continue;
    }
    const alias = Mangle.safeAlias(info.name);

    ctx.out.line(
      `${ind1}mori_refresh[__T_${alias}](ctx, ${String(info.slot)}, __H_${alias}, ${JSON.stringify(info.name)})`,
      syntheticOrigin(part.id, part.cell.sites.get(info.name)?.start.line ?? 0),
    );
  }
  for (const info of remainingSlots) {
    const siteLine = part.cell.sites.get(info.name)?.start.line ?? 0;

    ctx.out.emitStore(part.id, ind1, info, Mangle.mojoRef(info.name), siteLine, false);
    ctx.availableVars.add(info.name);
  }

  // Export value readers and live updaters while `__T_<alias>` is in scope.
  if (ctx.exportCells.has(part.id)) {
    for (const info of ownSlots) {
      const alias = Mangle.safeAlias(info.name);
      const siteLine = part.cell.sites.get(info.name)?.start.line ?? 0;
      const readSym = `${UNIT_PLACEHOLDER}_r${String(info.slot)}`;

      ctx.rawReadSymbols.set(info.name, readSym);
      ctx.out.emitExportedWrapper(
        part.id,
        ind1,
        readSym,
        `__mori_read_${String(info.slot)}`,
        [
          {
            text: `mori_read_json[__T_${alias}](ctx, ${String(info.slot)}, __H_${alias}, ${JSON.stringify(info.name)})`,
          },
        ],
        siteLine,
      );

      const liveStmt = part.cell.statements.find(
        (s) => s.kind === "live" && s.name === info.name,
      );
      const live = liveBindingOf(part.cell, info.name, liveStmt?.code);

      if (live !== null) {
        const assignSym = `${UNIT_PLACEHOLDER}_a${String(info.slot)}`;

        ctx.rawLiveSymbols.set(info.name, assignSym);
        ctx.out.emitExportedWrapper(
          part.id,
          ind1,
          assignSym,
          `__mori_assign_${String(info.slot)}`,
          [
            { text: `var __v = ${live.expr(info.slot)}` },
            {
              text: `mori_store[${JSON.stringify(info.name)}](ctx, ${String(info.slot)}, __H_${alias}, __v^)`,
              storeVar: info.name,
            },
          ],
          siteLine,
        );
      }
    }
  }

  if (introducesScope) {
    emitCell(ctx, idx + 1, depth + 1);
  }

  if (ctx.exportCells.has(part.id)) {
    const sym = `${UNIT_PLACEHOLDER}_c${cellTag}`;

    ctx.rawCellSymbols.set(part.id, sym);
    ctx.out.emitExportedWrapper(part.id, ind, sym, entryName, [
      { text: `${fnName}(ctx)` },
    ]);
  }

  if (!introducesScope) {
    emitCell(ctx, idx + 1, depth);
  }
}

/** Generates a Mojo source unit, content-addressed `unitKey`, symbols, slots, and line map. */
export function generate(
  parts: ReadonlyArray<Part>,
  options: GenerateOptions,
): GeneratedUnit {
  const ordered = orderCells(parts, options.extraNeeds);
  const symbols = collectSymbols(
    ordered,
    options.slotRegistry,
    options.workspaceHashes,
  );
  const closures = analyzeClosures(ordered, symbols);
  const out = new LineEmitter();

  if (options.workspaceHashes !== undefined && options.workspaceHashes.size > 0) {
    const wsDigest = [...options.workspaceHashes.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${v}`)
      .join(",");

    out.line(`# mori-workspace: ${wsDigest}`);
  }
  out.line(
    "from mori_rt import MoriAnchor, mori_drop_anchor, mori_store, mori_refresh, mori_get, mori_get_mut, mori_get_checked, mori_require, mori_ctx, mori_error, mori_show, mori_read_json, mori_live_i64, mori_live_f64, mori_live_bool, mori_live_str, mori_load",
  );

  // Pass 1: Module-level imports (deduplicated).
  const seenImports = new Set<string>();

  for (const part of ordered) {
    for (const stmt of part.cell.statements) {
      if (stmt.kind !== "import") {
        continue;
      }
      const key = stmt.code.trim();

      if (seenImports.has(key)) {
        continue;
      }
      seenImports.add(key);
      out.emitStatement(part.id, stmt, stmt.code, "");
    }
  }
  out.line("");

  // Pass 2: Module-level declarations (`struct`, `trait`, `comptime`, and non-closure `def`).
  for (const part of ordered) {
    const renames =
      closures.cellModuleRenames.get(part.id) ?? new Map<string, string>();
    const declStmts = part.cell.statements.filter((stmt) => {
      if (stmt.kind === "struct" || stmt.kind === "trait" || stmt.kind === "comptime") {
        return true;
      }
      if (stmt.kind === "def") {
        if (stmt.name === null) {
          return true;
        }
        const key = Mangle.isCellPrivateName(stmt.name)
          ? `${part.id}:${stmt.name}`
          : stmt.name;

        return !closures.closureDefs.has(key);
      }

      return false;
    });

    if (declStmts.length === 0) {
      continue;
    }
    out.line(`# --- cell: ${part.id} (declarations) ---`, syntheticOrigin(part.id));
    for (const stmt of declStmts) {
      out.emitStatement(
        part.id,
        stmt,
        Mangle.renameIdentifiers(stmt.code, renames),
        "",
      );
      out.line("");
    }
  }

  // Pass 3: Cell functions and exported entry points.
  const ctx: EmitContext = {
    ordered,
    exportCells: options.exportCells,
    symbols,
    closures,
    out,
    availableVars: new Set(),
    rawCellSymbols: new Map(),
    rawReadSymbols: new Map(),
    rawLiveSymbols: new Map(),
  };

  if (ordered.length > 0) {
    emitCell(ctx, 0, 0);
  }

  const template = out.lines.join("\n") + "\n";
  const unitKey = NodeCrypto.createHash("sha256")
    .update(template)
    .digest("hex")
    .slice(0, 16);
  const prefix = `m_${unitKey}`;
  const source = template.replaceAll(UNIT_PLACEHOLDER, prefix);
  const materialize = (map: ReadonlyMap<string, string>) =>
    new Map([...map].map(([k, v]) => [k, v.replaceAll(UNIT_PLACEHOLDER, prefix)]));

  return {
    unitKey,
    source,
    orderedIds: ordered.map((p) => p.id),
    slots: symbols.slots,
    cellSlots: symbols.cellSlots,
    cellSymbols: materialize(ctx.rawCellSymbols),
    readSymbols: materialize(ctx.rawReadSymbols),
    liveAssignSymbols: materialize(ctx.rawLiveSymbols),
    lineMap: out.lineMap,
    declHashes: symbols.declHashes,
    privateOwners: symbols.privateOwners,
    movedOwners: symbols.movedOwners,
  };
}
