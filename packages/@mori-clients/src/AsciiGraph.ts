/**
 * Renders a notebook's computation graph as text for terminals and logs.
 *
 * Cells appear layer by layer, roots first, each with its freshness glyph, the engine
 * its first-line marker names in a composite notebook, the names it defines with their
 * variable previews, the names it reads, and why its result is outdated. Below each
 * cell, one wire per child names the variables that flow along it. Diagnostics follow
 * the cell that carries them, and dependency cycles are listed at the end, since their
 * cells share a layer.
 *
 * ```text
 * layer 0
 *   ● threshold  %%sql  defs threshold = 500
 *       └─ threshold ─▶ tier
 * layer 1
 *   ◐ tier       %%js   defs tier = 'premium' · refs threshold
 *                       outdated (updated): threshold was updated (revision 0 → 1)
 * ```
 *
 * @example
 * ```ts
 * import * as AsciiGraph from "@mori/clients/AsciiGraph";
 *
 * console.log(AsciiGraph.render(session.state, { color: process.stdout.isTTY }));
 * ```
 *
 * @module
 */
import * as NodeUtil from "node:util";
import * as Marker from "@mori/protocol/Marker";
import type { CellOutput, VariableOutput } from "@mori/protocol/Schemas";
import * as Freshness from "./Freshness.ts";
import * as Words from "./Words.ts";
import * as Graph from "./Graph.ts";
import * as Session from "./Session.ts";

/** How the graph is drawn. */
export interface Options {
  /** Whether to color glyphs and labels with ANSI escapes. Defaults to false. */
  readonly color?: boolean | undefined;
}

const ansi = {
  current: "\u001b[32m",
  failed: "\u001b[31m",
  cancelled: "\u001b[2m",
  updated: "\u001b[33m",
  edited: "\u001b[35m",
  replaced: "\u001b[36m",
  restored: "\u001b[2m",
  ended: "\u001b[2m",
  running: "\u001b[34m",
  queued: "\u001b[2m",
  unexecuted: "\u001b[2m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  reset: "\u001b[0m",
} as const;

const terminalLabel = (text: string) =>
  NodeUtil.stripVTControlCharacters(text).replaceAll(/\p{Cc}/gu, (char) =>
    char === "\n" || char === "\r" || char === "\t" ? " " : "",
  );

/** The display name of a cell: its name, or its id when it is anonymous. */
export function label(cell: Pick<CellOutput, "id" | "name"> | undefined, id: string) {
  return cell === undefined || cell.name === "_" ? id : cell.name;
}

/**
 * Renders the graph of a notebook state.
 *
 * Uses the analysis only while it describes the current document, so a graph never
 * shows edges from an earlier revision.
 */
export function render(state: Session.NotebookState, options: Options = {}): string {
  const order = Session.cells(state).map((cell) => cell.id);

  return draw(
    Graph.build(order, Session.analysis(state)),
    Freshness.compute(state),
    Freshness.residency(state),
    state.cells,
    state.variables,
    markers(state),
    options,
  );
}

/**
 * The marker of each cell that names its engine, such as `%%sql`. Python needs none in a
 * composite document, so a Python cell shows one only when its code does.
 */
const markers = (state: Session.NotebookState): ReadonlyMap<string, string> =>
  new Map(
    [...(Session.isComposite(state) ? Session.describe(state) : [])].flatMap(
      ([id, { engine }]) => {
        const code = state.cells.get(id)?.code ?? null;
        const isMarked =
          code === null ? engine !== "python" : Marker.line(code) !== null;

        return engine !== null && isMarked ? [[id, `%%${engine}`] as const] : [];
      },
    ),
  );

/**
 * Renders a graph with the freshness, residency, cells, and variables it describes, and
 * the marker of each cell that names its engine.
 */
export function draw(
  graph: Graph.Graph,
  freshness: ReadonlyMap<string, Freshness.Freshness>,
  residency: ReadonlyMap<string, Freshness.Residency>,
  cells: ReadonlyMap<string, CellOutput>,
  variables: ReadonlyMap<string, VariableOutput>,
  engines: ReadonlyMap<string, string>,
  options: Options = {},
): string {
  const paint = (style: keyof typeof ansi, text: string) =>
    options.color ? `${ansi[style]}${text}${ansi.reset}` : text;

  const names = new Map(
    graph.nodes.map((node) => [
      node.id,
      terminalLabel(label(cells.get(node.id), node.id)),
    ]),
  );
  const width = Math.max(8, ...[...names.values()].map((name) => name.length));
  // A column for engines only when a cell names one, so other notebooks read as before.
  const column =
    engines.size === 0
      ? 0
      : Math.max(...[...engines.values()].map((tag) => tag.length)) + 2;
  const previews = new Map<string, string>();

  for (const variable of variables.values()) {
    if (variable.preview !== null) {
      previews.set(variable.name, variable.preview);
    }
  }

  const indent = " ".repeat(width + 6 + column);
  const lines: Array<string> = [];

  if (graph.nodes.length === 0) {
    return "(no cells)";
  }

  for (const [depth, layer] of graph.layers.entries()) {
    lines.push(paint("dim", `layer ${depth}`));

    for (const id of layer) {
      const node = graph.nodes.find((candidate) => candidate.id === id);
      const name = names.get(id);
      if (!node || name === undefined) {
        throw new Error("Unknown graph cell " + id);
      }
      const state = freshness.get(id) ?? { status: "unexecuted" as const };
      const held = residency.get(id);
      const tone = Words.tone(state, held);

      const facts = [
        node.defs.length > 0
          ? `defs ${node.defs
              .map((name) =>
                terminalLabel(
                  previews.has(name) ? `${name} = ${previews.get(name)}` : name,
                ),
              )
              .join(", ")}`
          : "",
        node.refs.length > 0 ? `refs ${node.refs.map(terminalLabel).join(", ")}` : "",
      ].filter((fact) => fact !== "");

      const engine =
        column === 0 ? "" : `  ${(engines.get(id) ?? "").padEnd(column - 2)}`;

      lines.push(
        `  ${paint(tone, Words.glyph(state, held))} ${paint("bold", name.padEnd(width))}${paint("dim", engine)}  ${facts.join(" · ")}`.trimEnd(),
      );

      if (state.status === "outdated") {
        lines.push(
          `${indent}${paint(tone, Words.describe(state, held))}: ${terminalLabel(state.detail)}`,
        );
      } else if (
        tone === "failed" ||
        tone === "cancelled" ||
        tone === "running" ||
        tone === "queued" ||
        tone === "ended" ||
        tone === "restored"
      ) {
        lines.push(`${indent}${paint(tone, Words.describe(state, held))}`);
      }

      for (const diagnostic of node.diagnostics) {
        lines.push(
          `      ${paint(diagnostic.severity === "error" ? "failed" : "updated", "!")} ${diagnostic.severity} ${terminalLabel(`${diagnostic.source}/${diagnostic.kind}: ${diagnostic.message}`)}`,
        );
      }

      const wires = graph.edges.filter((edge) => edge.from === id);

      for (const [index, edge] of wires.entries()) {
        const branch = index === wires.length - 1 ? "└─" : "├─";
        const carried =
          edge.names.length > 0 ? ` ${edge.names.map(terminalLabel).join(", ")} ` : " ";
        const arrow = edge.cyclic ? "─▷" : "─▶";
        lines.push(
          `      ${paint("dim", branch)}${carried}${paint("dim", arrow)} ${names.get(edge.to)}${edge.cyclic ? paint("failed", " (cycle)") : ""}`,
        );
      }
    }
  }

  if (graph.cycles.length > 0) {
    lines.push(paint("dim", "cycles"));

    for (const cycle of graph.cycles) {
      lines.push(
        `  ${paint("failed", "⟲")} ${cycle.map((id) => names.get(id)).join(" ⇄ ")}`,
      );
    }
  }

  return lines.join("\n");
}

/** The glyphs {@link draw} uses, with what each one means. */
export const legend =
  "● current  ○ not live (ended or restored)  ◐ outdated (updated)  ✎ outdated (edited)  ↻ outdated (replaced)  ◌ unexecuted  ⧗ queued  ▶ running  ✕ failed";
