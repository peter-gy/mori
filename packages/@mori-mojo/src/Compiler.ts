/**
 * Per-document Mojo compiler managing `refine`, `plan` coalescing, cancellation,
 * workspace dependency tracking, partial-failure isolation, and LRU `.o` caching.
 *
 * Subprocess invocation, JSON diagnostic parsing, workspace module tracking, and cache
 * eviction live in `internal/`; this module keeps the document build decisions together.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeFsPromises from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Graph from "@mori/core/Graph";
import * as Codegen from "./Codegen.ts";
import type * as Reader from "./Reader.ts";
import type * as Toolchain from "./Toolchain.ts";
import * as Cache from "./internal/cache.ts";
import * as Diagnostics from "./internal/diagnostics.ts";
import * as Invoke from "./internal/invoke.ts";
import * as Mangle from "./internal/mangle.ts";
import * as Worker from "./internal/worker.ts";
import * as Workspace from "./internal/workspace.ts";

/** Default maximum time for one `mojo build` invocation, catching infinite `comptime` loops. */
const defaultCompileTimeoutMs = 30_000;

/** One compiled document assembly produced by `refine` or `plan`. */
export interface Assembly {
  /** `cancelled` when a newer edit, caller abort, or `close()` stopped the build. */
  readonly status: "ready" | "cancelled";
  /** Compiled object and metadata for the healthy subset, or null when no cell compiles. */
  readonly build: {
    readonly unit: Codegen.GeneratedUnit;
    readonly objPath: string;
    readonly compileMs: number;
    readonly fromCache: boolean;
  } | null;
  /** Compiler diagnostics mapped back to each cell id. */
  readonly errors: ReadonlyMap<string, ReadonlyArray<Graph.Diagnostic>>;
  /** Cells skipped because an upstream cell failed to compile. */
  readonly skipped: ReadonlySet<string>;
  /** Extra reads discovered from compiler diagnostics (for example out-of-order names). */
  readonly discoveredReads: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface CompilerOptions {
  readonly workspace?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly cacheLimits?: Cache.CacheLimits | undefined;
}

interface BuildTask {
  readonly gen: number;
  readonly isRefine: boolean;
  readonly docHash: string;
  readonly fingerprint: string;
  readonly exportCells: ReadonlySet<string>;
  readonly controller: AbortController;
  pinnedCount: number;
  readonly promise: Promise<Assembly>;
}

/** What a build that was stopped answers. */
export const cancelled: Assembly = {
  status: "cancelled",
  build: null,
  errors: new Map(),
  skipped: new Set(),
  discoveredReads: new Map(),
};

/** Locates the first non-member occurrence of identifier `name` in `code` for diagnostic ranges. */
function findIdentifierRange(code: string, name: string): Graph.Range | null {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const re = new RegExp(`(?<!\\.)\\b${escaped}\\b`);
  const lines = code.split("\n");

  for (let line = 0; line < lines.length; line++) {
    const m = re.exec(lines[line]);

    if (m !== null) {
      return {
        start: { line, character: m.index },
        end: { line, character: m.index + name.length },
      };
    }
  }

  return null;
}

/** Whether `part` evaluates compile-time code that could loop indefinitely. */
function evaluatesComptime(part: Codegen.Part): boolean {
  return (
    part.cell.statements.some((stmt) => stmt.kind === "comptime") ||
    /\bcomptime\b/.test(part.code)
  );
}

/** Per-document Mojo compiler managing `refine`, `plan` coalescing, cancellation, and LRU `.o` cache. */
export class DocumentCompiler {
  private readonly toolchain: Toolchain.Toolchain;
  private readonly workspace: string | null;
  private readonly timeoutMs: number;
  private readonly dir: string;
  private readonly slotRegistry = new Map<string, number>();
  private readonly cache: Cache.ObjectCache;

  /** Declaration hashes as of the last committed `plan`, so multi-edit `refine` exports every dirty cell. */
  private readonly plannedHashes = new Map<string, string>();
  /** Declaration hashes of cells that compiled with their exports, which have nothing left to report. */
  private readonly checkedHashes = new Set<string>();
  private docGen = 0;
  private lastAssembly: {
    readonly gen: number;
    readonly docHash: string;
    readonly fingerprint: string;
    readonly assembly: Assembly;
  } | null = null;
  private inFlight: BuildTask | null = null;
  /** Latest `refine` task, which only `close()` cancels. */
  private inFlightRefine: BuildTask | null = null;
  /** Every live compilation (including replaced pinned builds and scratch builds), awaited on `close()`. */
  private readonly activeBuilds = new Set<BuildTask>();
  private closed = false;

  constructor(toolchain: Toolchain.Toolchain, options: CompilerOptions = {}) {
    this.toolchain = toolchain;
    this.workspace = options.workspace ?? null;
    this.timeoutMs = options.timeoutMs ?? defaultCompileTimeoutMs;
    this.cache = new Cache.ObjectCache(options.cacheLimits);
    this.dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-mojo-obj-"));
  }

  /** Stable slot registry shared between `Compiler` and `Session`. */
  slots(): Map<string, number> {
    return this.slotRegistry;
  }

  /** Returns or allocates the stable integer slot id for `name`. */
  slotOf(name: string): number {
    const existing = this.slotRegistry.get(name);

    if (existing !== undefined) {
      return existing;
    }
    let next = 0;

    for (const s of this.slotRegistry.values()) {
      if (s >= next) {
        next = s + 1;
      }
    }
    this.slotRegistry.set(name, next);

    return next;
  }

  private documentFingerprint(
    parts: ReadonlyArray<Codegen.Part>,
    workspaceOverall: string,
    exportCells: ReadonlySet<string>,
  ): string {
    const hash = NodeCrypto.createHash("sha256");

    hash.update("WS:");
    hash.update(workspaceOverall);
    hash.update("\0");
    for (const part of parts) {
      hash.update(part.id);
      hash.update("\0");
      hash.update(part.code);
      hash.update("\0");
    }
    hash.update("EXPORTS:");
    for (const id of [...exportCells].sort()) {
      hash.update(id);
      hash.update(",");
    }

    return hash.digest("hex").slice(0, 20);
  }

  /** Chooses which cells `refine` should export: every cell changed since the last `plan` (or all initially). */
  private dirtyExports(
    parts: ReadonlyArray<Codegen.Part>,
    ws: Workspace.WorkspaceSnapshot,
  ): Set<string> {
    const ordered = Codegen.orderCells(parts);
    const probe = Codegen.generate(ordered, {
      exportCells: new Set(),
      slotRegistry: new Map(this.slotRegistry),
      workspaceHashes: ws.byCell,
    });

    if (this.plannedHashes.size === 0) {
      return new Set(ordered.map((p) => p.id));
    }
    const dirty = new Set<string>();

    for (const part of ordered) {
      if (this.plannedHashes.get(part.id) !== probe.declHashes.get(part.id)) {
        dirty.add(part.id);
      }
    }

    return dirty.size === 0 ? new Set(ordered.map((p) => p.id)) : dirty;
  }

  /** Whether `assembly` of `parts` holds every error that compiling all of them would find. */
  private reportsOn(
    parts: ReadonlyArray<Codegen.Part>,
    { build, errors, skipped }: Assembly,
  ): boolean {
    return parts.every(
      ({ id }) =>
        errors.has(id) ||
        skipped.has(id) ||
        (build !== null &&
          (build.unit.cellSymbols.has(id) ||
            this.checkedHashes.has(build.unit.declHashes.get(id) ?? ""))),
    );
  }

  /**
   * Compiles the document during `Opened.refine` or `Session.refine`.
   *
   * It never cancels another `refine`, since the analysis of an edit and the run of the
   * revision before it can both be waiting for one.
   */
  refine(parts: ReadonlyArray<Codegen.Part>): Promise<Assembly> {
    if (this.closed) {
      return Promise.resolve(cancelled);
    }
    const ws = Workspace.fingerprintWorkspace(this.workspace, parts);
    const exportCells = this.dirtyExports(parts, ws);
    const docHash = this.documentFingerprint(parts, ws.overall, new Set());
    const fingerprint = this.documentFingerprint(parts, ws.overall, exportCells);

    if (
      this.lastAssembly !== null &&
      (this.lastAssembly.fingerprint === fingerprint ||
        (this.lastAssembly.docHash === docHash &&
          this.reportsOn(parts, this.lastAssembly.assembly))) &&
      (this.lastAssembly.assembly.build === null ||
        this.cache.get(this.lastAssembly.assembly.build.unit.unitKey) !== undefined)
    ) {
      return Promise.resolve(this.lastAssembly.assembly);
    }
    if (
      this.inFlightRefine !== null &&
      this.inFlightRefine.fingerprint === fingerprint
    ) {
      return this.inFlightRefine.promise;
    }
    if (this.inFlight !== null && this.inFlight.fingerprint === fingerprint) {
      return this.inFlight.promise;
    }

    return this.startBuild(parts, ws, exportCells, docHash, fingerprint, false);
  }

  /**
   * Ensures an object exporting `targetIds` is compiled for `Session.plan`.
   *
   * Joins an in-flight `refine` or `plan` build if it covers `targetIds` for the same
   * document and workspace state, counting every waiting caller equally.
   */
  plan(
    parts: ReadonlyArray<Codegen.Part>,
    targetIds: ReadonlyArray<string>,
    signal?: AbortSignal,
  ): Promise<Assembly> {
    if (this.closed || signal?.aborted) {
      return Promise.resolve(cancelled);
    }
    const ws = Workspace.fingerprintWorkspace(this.workspace, parts);
    const targetSet = new Set(targetIds);
    const docHash = this.documentFingerprint(parts, ws.overall, new Set());
    const exactFp = this.documentFingerprint(parts, ws.overall, targetSet);

    const recordPlanned = (assembly: Assembly): Assembly => {
      if (assembly.status === "ready" && assembly.build !== null) {
        for (const id of targetIds) {
          const h = assembly.build.unit.declHashes.get(id);

          if (h !== undefined) {
            this.plannedHashes.set(id, h);
          }
        }
      }

      return assembly;
    };

    if (this.lastAssembly !== null && this.lastAssembly.docHash === docHash) {
      const cachedAssembly = this.lastAssembly.assembly;
      const built = cachedAssembly.build;
      const stillOnDisk =
        built === null || this.cache.get(built.unit.unitKey) !== undefined;
      const covers =
        stillOnDisk &&
        built !== null &&
        targetIds.every(
          (id) =>
            built.unit.cellSymbols.has(id) ||
            cachedAssembly.errors.has(id) ||
            cachedAssembly.skipped.has(id),
        );

      if (stillOnDisk && (this.lastAssembly.fingerprint === exactFp || covers)) {
        const result: Assembly =
          built === null
            ? cachedAssembly
            : {
                ...cachedAssembly,
                build: { ...built, compileMs: 0, fromCache: true },
              };

        return Promise.resolve(recordPlanned(result));
      }
    }

    const joinable = [this.inFlight, this.inFlightRefine].find(
      (task): task is BuildTask =>
        task !== null &&
        task.docHash === docHash &&
        [...targetSet].every((id) => task.exportCells.has(id)),
    );

    if (joinable !== undefined) {
      return this.attachPinnedCaller(joinable, signal).then(recordPlanned);
    }

    // Never abort an in-flight `refine` from `plan`: its diagnostics still belong to the edited document.
    return this.startBuild(parts, ws, targetSet, docHash, exactFp, true, signal).then(
      recordPlanned,
    );
  }

  /** Compiles one ephemeral scratch snippet nested after `liveParts` without touching `refine`'s cache. */
  compileScratch(
    liveParts: ReadonlyArray<Codegen.Part>,
    scratchPart: Codegen.Part,
    signal?: AbortSignal,
  ): Promise<Assembly> {
    if (this.closed || signal?.aborted) {
      return Promise.resolve(cancelled);
    }
    const combined = [...liveParts, scratchPart];
    const ws = Workspace.fingerprintWorkspace(this.workspace, combined);
    const controller = new AbortController();
    const onAbort = () => controller.abort();

    signal?.addEventListener("abort", onAbort, { once: true });

    const promise = this.assemble(
      combined,
      ws,
      new Set([scratchPart.id]),
      controller.signal,
      new Map(this.slotRegistry),
    ).finally(() => {
      signal?.removeEventListener("abort", onAbort);
      this.activeBuilds.delete(task);
    });

    const task: BuildTask = {
      gen: -1,
      isRefine: false,
      docHash: "",
      fingerprint: "",
      exportCells: new Set([scratchPart.id]),
      controller,
      pinnedCount: 1,
      promise,
    };

    this.activeBuilds.add(task);

    return promise;
  }

  /** Attaches one pinned `plan` caller to `task`, only aborting `task` if every caller aborts. */
  private attachPinnedCaller(task: BuildTask, signal?: AbortSignal): Promise<Assembly> {
    task.pinnedCount += 1;
    let released = false;
    const release = (abort: boolean) => {
      if (released) {
        return;
      }
      released = true;
      signal?.removeEventListener("abort", onAbort);
      task.pinnedCount = Math.max(0, task.pinnedCount - 1);
      if (abort && task.pinnedCount === 0 && !task.isRefine) {
        task.controller.abort();
      }
    };
    const onAbort = () => release(true);

    signal?.addEventListener("abort", onAbort, { once: true });

    return task.promise.then((assembly) => {
      const callerAborted = signal?.aborted === true;

      release(false);

      return callerAborted ? cancelled : assembly;
    });
  }

  private startBuild(
    parts: ReadonlyArray<Codegen.Part>,
    ws: Workspace.WorkspaceSnapshot,
    exportCells: ReadonlySet<string>,
    docHash: string,
    fingerprint: string,
    pinned: boolean,
    externalSignal?: AbortSignal,
  ): Promise<Assembly> {
    const controller = new AbortController();
    const gen = ++this.docGen;

    const promise = this.assemble(parts, ws, exportCells, controller.signal)
      .then((assembly) => {
        if (
          assembly.status === "ready" &&
          !controller.signal.aborted &&
          !this.closed &&
          gen === this.docGen
        ) {
          this.lastAssembly = { gen, docHash, fingerprint, assembly };
          for (const id of assembly.build?.unit.cellSymbols.keys() ?? []) {
            this.checkedHashes.add(assembly.build?.unit.declHashes.get(id) ?? "");
          }
        }

        return assembly;
      })
      .finally(() => {
        this.activeBuilds.delete(task);
        if (this.inFlight === task) {
          this.inFlight = null;
        }
        if (this.inFlightRefine === task) {
          this.inFlightRefine = null;
        }
      });

    const task: BuildTask = {
      gen,
      isRefine: !pinned,
      docHash,
      fingerprint,
      exportCells,
      controller,
      pinnedCount: 0,
      promise,
    };

    this.activeBuilds.add(task);
    this.inFlight = task;
    if (!pinned) {
      this.inFlightRefine = task;
    }

    return pinned ? this.attachPinnedCaller(task, externalSignal) : promise;
  }

  private async assemble(
    parts: ReadonlyArray<Codegen.Part>,
    ws: Workspace.WorkspaceSnapshot,
    exportCells: ReadonlySet<string>,
    signal?: AbortSignal,
    slotRegistry: Map<string, number> = this.slotRegistry,
  ): Promise<Assembly> {
    const artifacts = await Worker.prepareArtifacts(this.toolchain);

    if (signal?.aborted || this.closed) {
      return cancelled;
    }

    const errors = new Map<string, Array<Graph.Diagnostic>>();
    const skipped = new Set<string>();
    const discoveredReads = new Map<string, Set<string>>();
    const extraNeeds = new Map<string, Set<string>>();
    const partsById = new Map(parts.map((p) => [p.id, p]));
    const owner = new Map<string, string>();
    const wildcardCells = new Set<string>();
    const privateOwners = new Map<string, string>();
    const movedOwners = new Map<string, string>();

    for (const part of parts) {
      if (part.cell.hasWildcardImport) {
        wildcardCells.add(part.id);
      }
      for (const d of part.cell.defs) {
        if (!owner.has(d)) {
          owner.set(d, part.id);
        }
      }
      const publicVars = new Set(part.cell.varDefs);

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
            if (Mangle.isCellPrivateName(n) && !privateOwners.has(n)) {
              privateOwners.set(n, part.id);
            } else if (
              stmt.kind === "var" &&
              !n.startsWith("_") &&
              !publicVars.has(n) &&
              !movedOwners.has(n)
            ) {
              movedOwners.set(n, part.id);
            }
          }
        }
      }
    }

    // Reject cells with reader syntax errors, top-level `ref`, or reads of another cell's
    // private `_` name or moved-away variable up front without invoking `mojo`.
    let active: Array<Codegen.Part> = [];

    for (const part of parts) {
      if (part.cell.error !== null) {
        errors.set(part.id, [part.cell.error]);
        continue;
      }
      // An import whose value has not arrived has no type yet, so its readers wait with it.
      if (part.cell.form?.kind === "load") {
        skipped.add(part.id);
        continue;
      }
      const topRef = part.cell.statements.find((s) => s.kind === "ref");

      if (topRef !== undefined) {
        errors.set(part.id, [
          {
            source: "mojo",
            kind: "compile-error",
            severity: "error",
            message:
              "Top-level 'ref' cannot be kept across cells. Bind an owning 'var' copy instead.",
            range: {
              start: { line: topRef.startLine, character: 0 },
              end: { line: topRef.startLine, character: 3 },
            },
            related: [],
          },
        ]);
        continue;
      }
      const badAccess: Array<Graph.Diagnostic> = [];

      for (const r of part.cell.reads) {
        const privOwner = privateOwners.get(r);
        const movedOwner = movedOwners.get(r);

        if (privOwner !== undefined && privOwner !== part.id) {
          badAccess.push({
            source: "mojo",
            kind: "compile-error",
            severity: "error",
            message: `Use of unknown declaration '${r}': '${r}' is private to its cell`,
            range: findIdentifierRange(part.code, r),
            related: [],
          });
        } else if (
          movedOwner !== undefined &&
          movedOwner !== part.id &&
          !owner.has(r)
        ) {
          badAccess.push({
            source: "mojo",
            kind: "compile-error",
            severity: "error",
            message: `Use of unknown declaration '${r}': '${r}' was moved away in its cell`,
            range: findIdentifierRange(part.code, r),
            related: [],
          });
        }
      }
      if (badAccess.length > 0) {
        errors.set(part.id, badAccess);
        continue;
      }
      active.push(part);
    }

    // The document refuses a cycle and what reads from it, so neither needs to compile.
    const ordered = new Set<string>();

    for (let size = -1; size < ordered.size;) {
      size = ordered.size;
      for (const { id, cell } of parts) {
        if (
          cell.reads.every((name) => {
            const from = owner.get(name);

            return from === undefined || from === id || ordered.has(from);
          })
        ) {
          ordered.add(id);
        }
      }
    }
    active = active.filter(({ id }) => {
      if (!ordered.has(id)) {
        skipped.add(id);
      }

      return ordered.has(id);
    });

    const activeExports = new Set(exportCells);
    // Strictly terminating loop: each non-terminal round either removes at least one cell
    // from `active` or adds a new pair to `extraNeeds`.
    const maxPasses = Math.max(16, parts.length * parts.length + 16);

    for (let pass = 0; pass < maxPasses; pass++) {
      if (signal?.aborted || this.closed) {
        return cancelled;
      }
      // Drop cells whose upstream owner failed or was skipped.
      let pruned = true;

      while (pruned) {
        pruned = false;
        active = active.filter((part) => {
          const blocked = part.cell.reads.some((name) => {
            const from = owner.get(name);

            return (
              from !== undefined &&
              from !== part.id &&
              (errors.has(from) || skipped.has(from))
            );
          });

          if (blocked) {
            skipped.add(part.id);
            activeExports.delete(part.id);
            pruned = true;
          }

          return !blocked;
        });
      }

      const runnableExports = new Set(
        active.flatMap((p) => (activeExports.has(p.id) ? [p.id] : [])),
      );

      if (active.length === 0 || runnableExports.size === 0) {
        return { status: "ready", build: null, errors, skipped, discoveredReads };
      }

      const unit = Codegen.generate(active, {
        exportCells: runnableExports,
        slotRegistry,
        extraNeeds,
        workspaceHashes: ws.byCell,
      });

      const cached = this.cache.get(unit.unitKey);

      if (cached !== undefined) {
        return {
          status: "ready",
          build: {
            unit: cached.unit,
            objPath: cached.objPath,
            compileMs: 0,
            fromCache: true,
          },
          errors,
          skipped,
          discoveredReads,
        };
      }

      const outcome = await Invoke.compileUnit({
        toolchain: this.toolchain,
        artifacts,
        workspace: this.workspace,
        tempDir: this.dir,
        unit,
        timeoutMs: this.timeoutMs,
        signal,
      });

      if (outcome.aborted || this.closed) {
        return cancelled;
      }
      if (outcome.timedOut) {
        const msg = `Mojo compilation timed out after ${String(Math.round(this.timeoutMs / 1000))}s (check for an infinite comptime loop)`;
        const comptimeCulprits = active.filter(evaluatesComptime);

        if (comptimeCulprits.length > 0 && comptimeCulprits.length < active.length) {
          for (const culprit of comptimeCulprits) {
            errors.set(culprit.id, [
              {
                source: "mojo",
                kind: "compile-error",
                severity: "error",
                message: msg,
                range: null,
                related: [],
              },
            ]);
            activeExports.delete(culprit.id);
          }
          const culpritIds = new Set(comptimeCulprits.map((c) => c.id));

          active = active.filter((p) => !culpritIds.has(p.id));
          continue;
        }
        const blamed =
          comptimeCulprits.length > 0
            ? comptimeCulprits.map((c) => c.id)
            : [...runnableExports];

        for (const id of blamed) {
          errors.set(id, [
            {
              source: "mojo",
              kind: "compile-error",
              severity: "error",
              message: msg,
              range: null,
              related: [],
            },
          ]);
        }

        return { status: "ready", build: null, errors, skipped, discoveredReads };
      }

      const parsedDiags = Diagnostics.parseDiagnostics(
        outcome.stderr,
        outcome.srcPath,
        unit,
        partsById,
      );

      if (outcome.code === 0) {
        this.cache.put(unit.unitKey, outcome.objPath, unit);

        return {
          status: "ready",
          build: {
            unit,
            objPath: outcome.objPath,
            compileMs: outcome.compileMs,
            fromCache: false,
          },
          errors,
          skipped,
          discoveredReads,
        };
      }

      // Check whether an unknown-declaration error belongs to a cell ordered further down.
      let reordered = false;

      for (const d of parsedDiags) {
        if (d.severity !== "error" || d.cellId === null) {
          continue;
        }
        const missing = /use of unknown declaration '([^']+)'/.exec(d.message)?.[1];
        const from = missing !== undefined ? owner.get(missing) : undefined;

        if (
          missing !== undefined &&
          from !== undefined &&
          from !== d.cellId &&
          unit.orderedIds.indexOf(from) > unit.orderedIds.indexOf(d.cellId)
        ) {
          const needs = extraNeeds.get(d.cellId) ?? new Set<string>();

          if (!needs.has(from) && !extraNeeds.get(from)?.has(d.cellId)) {
            needs.add(from);
            extraNeeds.set(d.cellId, needs);
            const disc = discoveredReads.get(d.cellId) ?? new Set<string>();

            disc.add(missing);
            discoveredReads.set(d.cellId, disc);
            reordered = true;
          }
        }
      }
      if (reordered) {
        continue;
      }

      const mapped = Diagnostics.toGraphDiagnostics(parsedDiags, partsById);
      const brokenIds = new Set<string>();
      const failedWildcard = [...wildcardCells].some(
        (id) =>
          errors.has(id) ||
          (mapped.get(id)?.some((d) => d.severity === "error") ?? false),
      );

      for (const [cellId, diags] of mapped) {
        if (diags.some((d) => d.severity === "error")) {
          // If a wildcard import failed and another cell only fails with unknown declaration(s),
          // mark it skipped instead of blaming it with a spurious compile error.
          const onlyUnknownDecl =
            failedWildcard &&
            !wildcardCells.has(cellId) &&
            diags.every((d) => /use of unknown declaration '/i.test(d.message));

          if (onlyUnknownDecl) {
            skipped.add(cellId);
          } else {
            errors.set(cellId, diags);
          }
          brokenIds.add(cellId);
        }
      }

      if (brokenIds.size === 0) {
        const fallbackMsg =
          parsedDiags.find((d) => d.severity === "error")?.message ??
          (outcome.stderr.trim() || "Mojo compilation failed");

        for (const id of runnableExports) {
          errors.set(id, [
            {
              source: "mojo",
              kind: "compile-error",
              severity: "error",
              message: fallbackMsg,
              range: null,
              related: [],
            },
          ]);
        }

        return { status: "ready", build: null, errors, skipped, discoveredReads };
      }

      // Exclude broken cells and retry compiling remaining healthy cells.
      active = active.filter((p) => !brokenIds.has(p.id));
      for (const id of brokenIds) {
        activeExports.delete(id);
      }
    }

    for (const id of activeExports) {
      errors.set(id, [
        {
          source: "mojo",
          kind: "compile-error",
          severity: "error",
          message: "Mojo compilation did not converge within the pass limit",
          range: null,
          related: [],
        },
      ]);
    }

    return { status: "ready", build: null, errors, skipped, discoveredReads };
  }

  /** Aborts every running compilation, waits for all subprocesses to exit, then removes `.o` files. */
  async close(): Promise<void> {
    this.closed = true;
    const running = [...this.activeBuilds];

    for (const task of running) {
      task.controller.abort();
    }
    this.inFlight = null;
    this.inFlightRefine = null;
    await Promise.allSettled(running.map((task) => task.promise));
    this.cache.clear();
    await NodeFsPromises.rm(this.dir, { recursive: true, force: true });
  }
}

/** Merges compiler diagnostics and discovered reads back into cell readings for `Opened.refine`. */
export function readings(
  parts: ReadonlyArray<Codegen.Part>,
  assembly: Assembly,
): Map<string, Reader.Cell> {
  if (assembly.status === "cancelled") {
    return new Map();
  }
  const out = new Map<string, Reader.Cell>();

  for (const { id, cell } of parts) {
    // The compiler saw generated code in place of an import, so its places mean nothing there.
    const cellErrors = assembly.errors
      .get(id)
      ?.map((found) =>
        cell.form?.kind === "load"
          ? { ...found, range: cell.sites.get(cell.form.name) ?? null }
          : found,
      );
    const extra = assembly.discoveredReads.get(id);
    const mergedReads =
      extra === undefined ? cell.reads : [...new Set([...cell.reads, ...extra])];

    out.set(id, {
      ...cell,
      reads: mergedReads,
      error: cellErrors?.[0] ?? cell.error,
      findings: cellErrors === undefined ? cell.findings : cellErrors.slice(1),
    });
  }

  return out;
}
