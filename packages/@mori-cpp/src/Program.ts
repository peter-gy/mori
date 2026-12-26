/**
 * Puts the cells of a notebook together as one C++ program, and reads from the compiler
 * what each cell defines, reads and gets wrong.
 *
 * A cell that does not compile must not stop the others, so the program is built again
 * without it and without the cells that need it.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import * as Compiler from "./Compiler.ts";
import type * as Reader from "./Reader.ts";

export type Part = Cells.Part<Reader.Cell>;

/** A cell's code as the program has it, with the variables that the host writes. */
export const unitOf = ({ id, code, cell }: Part): Compiler.Unit =>
  Compiler.unit(
    id,
    code,
    cell.form?.kind === "load" ? [cell.form.name] : cell.lives.map(({ name }) => name),
  );

/** Whether a part is an import whose value has not arrived, so its type is not known. */
export const isWaiting = ({ code, cell }: Part) =>
  cell.form?.kind === "load" && code.includes("mori::load(");

/** A program and the cells it had to leave out. */
export interface Assembly {
  /** The build, or null when no cell compiles. */
  readonly build: Compiler.Build | null;
  /** The cells it was asked to put together, in order. */
  readonly asked: ReadonlyArray<Compiler.Unit>;
  /** The cells the build has. */
  readonly units: ReadonlyArray<Compiler.Unit>;
  /** What the compiler found wrong, by cell. */
  readonly errors: ReadonlyMap<string, ReadonlyArray<Graph.Diagnostic>>;
  /** Cells that were left out because they need one that does not compile. */
  readonly skipped: ReadonlySet<string>;
}

/** The cell that defines each name. */
const owners = (parts: ReadonlyArray<Part>) => {
  const found = new Map<string, string>();

  for (const { id, cell } of parts) {
    for (const name of cell.defs) {
      if (!found.has(name)) {
        found.set(name, id);
      }
    }
  }

  return found;
};

/** For a cell, the cells that the compiler found it needs, which the reader did not see. */
type Needs = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Orders cells so that each comes after the ones it mentions, and otherwise as they are.
 * What the compiler found counts more than a mention, which can be another thing of the
 * same name.
 */
export function order(
  parts: ReadonlyArray<Part>,
  found: Needs = new Map(),
): Array<Part> {
  const owner = owners(parts);
  const byId = new Map(parts.map((part) => [part.id, part]));
  const placed = new Set<string>();
  const ordered: Array<Part> = [];

  const place = (part: Part) => {
    if (placed.has(part.id)) {
      return;
    }
    placed.add(part.id);
    const mentioned = part.cell.reads.map((name) => owner.get(name) ?? "");

    for (const id of [...(found.get(part.id) ?? []), ...mentioned]) {
      const needed = byId.get(id);

      if (needed !== undefined && found.get(id)?.has(part.id) !== true) {
        place(needed);
      }
    }
    ordered.push(part);
  };

  parts.forEach(place);

  return ordered;
}

/** The cells that belong in a program, in order. An export is the host's own business. */
export const membersOf = (parts: ReadonlyArray<Part>, found?: Needs) =>
  order(parts, found).filter(
    (part) => part.cell.form?.kind !== "export" && !isWaiting(part),
  );

/** A column that counts bytes of UTF-8 as one that counts UTF-16 units, as editors do. */
function character(line: string, column: number): number {
  const bytes = Buffer.from(line).subarray(0, Math.max(0, column - 1));

  return bytes.toString("utf8").length;
}

/** What the compiler found in a cell, in the protocol's form. */
export function diagnostic(
  found: Compiler.Diagnostic,
  code: string,
  hint: string | null,
): Graph.Diagnostic {
  const line = code.split("\n")[found.line - 1];
  const start =
    line === undefined
      ? null
      : { line: found.line - 1, character: character(line, found.col) };
  const word = /^(?:\w+|[^\w\s]+)/.exec(line?.slice(start?.character ?? 0) ?? "")?.[0];
  const length = found.len ?? Math.max(1, word?.length ?? 1);
  const message = [found.message, found.help, hint]
    .filter((text) => text !== undefined && text !== null && text !== "")
    .join(". ");

  return {
    source: "cpp",
    kind: "compile-error",
    severity: found.severity === "error" ? "error" : "warning",
    message: message.charAt(0).toUpperCase() + message.slice(1),
    range:
      start === null
        ? null
        : { start, end: { line: start.line, character: start.character + length } },
    related: found.notes.flatMap((note) =>
      note.file === null || note.file === found.file
        ? []
        : [
            {
              cell_id: Protocol.Schemas.CellId.make(note.file),
              range: null,
              message: note.message,
            },
          ],
    ),
  };
}

/** Compiles `parts`, in any order, over the places in `state`. */
export async function assemble(
  parts: ReadonlyArray<Part>,
  state: Uint8Array,
): Promise<Assembly> {
  const errors = new Map<string, ReadonlyArray<Graph.Diagnostic>>();
  const skipped = new Set<string>();
  const owner = owners(parts);
  const asked = membersOf(parts).map(unitOf);
  const found = new Map<string, Set<string>>();
  let rest = membersOf(parts).filter(({ cell }) => cell.error === null);

  for (const { id, cell } of parts) {
    if (cell.error !== null) {
      errors.set(id, [cell.error]);
    }
  }
  for (const part of parts) {
    if (isWaiting(part)) {
      skipped.add(part.id);
    }
  }

  for (;;) {
    // Dependencies come first in the order, so one pass finds everything a broken cell stops.
    rest = rest.filter(({ id, cell }) => {
      const stopped = cell.reads.some((name) => {
        const from = owner.get(name);

        return (
          from !== undefined && from !== id && (errors.has(from) || skipped.has(from))
        );
      });

      if (stopped) {
        skipped.add(id);
      }

      return !stopped;
    });
    const units = rest.map(unitOf);

    if (units.length === 0) {
      return { build: null, asked, units, errors, skipped };
    }
    const outcome = await Compiler.compile(units, state);

    if (outcome.kind === "built") {
      return { build: outcome, asked, units, errors, skipped };
    }
    // A name that is not there yet can belong to a cell further down.
    let moved = false;

    for (const { file, message } of outcome.diagnostics) {
      const name = /undeclared identifier '(\w+)'|unknown type name '(\w+)'/i.exec(
        message,
      );
      const from = owner.get(name?.[1] ?? name?.[2] ?? "");
      const needs = found.get(file ?? "") ?? new Set();
      const places = rest.map(({ id }) => id);

      if (
        file !== null &&
        from !== undefined &&
        places.indexOf(from) > places.indexOf(file) &&
        !needs.has(from) &&
        found.get(from)?.has(file) !== true
      ) {
        found.set(file, needs.add(from));
        moved = true;
      }
    }
    if (moved) {
      const left = new Set(rest.map(({ id }) => id));

      rest = membersOf(parts, found).filter(({ id }) => left.has(id));
      continue;
    }
    const wrong = new Map<string, Array<Graph.Diagnostic>>();

    for (const found of outcome.diagnostics) {
      const part = rest.find(({ id }) => id === found.file);

      if (part === undefined || found.severity !== "error") {
        continue;
      }
      const foreign = part.cell.reads.find((name) => {
        const from = owner.get(name);

        return (
          /\bconst\b|read-only/.test(found.message) &&
          from !== undefined &&
          from !== part.id &&
          new RegExp(`\\b${name}\\b`).test(part.code.split("\n")[found.line - 1] ?? "")
        );
      });
      const list = wrong.get(part.id) ?? [];

      list.push(
        diagnostic(
          found,
          part.code,
          foreign === undefined
            ? null
            : `Another cell defines ${foreign}, so this one can only read it. Change it there, or change a copy`,
        ),
      );
      wrong.set(part.id, list);
    }
    if (wrong.size === 0) {
      // The compiler blames no cell, so none can be left out for it.
      const [found] = outcome.diagnostics.filter(
        ({ severity }) => severity === "error",
      );
      const general = diagnostic(
        {
          ...(found ?? { col: 0, notes: [], message: "The C++ compiler failed" }),
          file: null,
          line: 0,
          severity: "error",
        },
        "",
        null,
      );

      for (const { id } of rest) {
        errors.set(id, [general]);
      }

      return { build: null, asked, units: [], errors, skipped };
    }
    for (const [id, list] of wrong) {
      errors.set(id, list);
    }
    rest = rest.filter(({ id }) => !wrong.has(id));
  }
}

/** Reads the cells of a document as the compiler understood them. */
export function readings(
  parts: ReadonlyArray<Part>,
  { build, errors }: Assembly,
): Map<string, Reader.Cell> {
  const found = new Map<string, Reader.Cell>();
  const macros = new Map(
    parts.flatMap(({ id, cell }) => cell.macros.map((name) => [name, id] as const)),
  );
  const index = new Map(build?.facts.cells.map(({ id }, at) => [id, at]));

  for (const { id, cell } of parts) {
    const at = index.get(id);

    if (build === null || at === undefined) {
      found.set(id, {
        ...cell,
        error: errors.get(id)?.[0] ?? null,
        findings: errors.get(id)?.slice(1),
      });
      continue;
    }
    const { facts } = build;
    const named = facts.definitions.filter((definition) => definition.cell === at);
    const defs = [...new Set([...cell.macros, ...named.map(({ name }) => name)])];
    const reads = new Set(
      facts.uses.flatMap(([user, , name]) => (user === at ? [name] : [])),
    );

    for (const name of cell.mentions) {
      if (macros.has(name) && macros.get(name) !== id) {
        reads.add(name);
      }
    }
    for (const [caller, called] of facts.calls) {
      // An operator or a specialization is used without its cell being named.
      const provider = facts.definitions.find(
        (definition) => definition.cell === called,
      );

      if (caller === at && provider !== undefined) {
        reads.add(provider.name);
      }
    }
    found.set(id, {
      ...cell,
      defs,
      reads: [...reads],
      findings: facts.changes.flatMap(([changer, from, name, through]) => {
        const other = facts.cells[from]?.id;

        return changer !== at || other === undefined
          ? []
          : [
              {
                source: "cpp",
                kind: "changes-other-cell",
                severity: "warning",
                message: `This cell changes ${name}, which another cell defines, through ${through}. Cells that read ${name} do not run again for it`,
                range: null,
                related: [
                  {
                    cell_id: Protocol.Schemas.CellId.make(other),
                    range: null,
                    message: `Defines ${name}`,
                  },
                ],
              } satisfies Graph.Diagnostic,
            ];
      }),
    });
  }

  return found;
}
