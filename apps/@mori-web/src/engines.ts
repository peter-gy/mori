/**
 * The logos and names the web app shows for cells and files, from the registered
 * engines' declarations.
 *
 * @module
 */
import * as Engines from "@mori/compose/Engines";
import { isLogo, logoLabel } from "@mori/design";
import type { Engine, LogoName } from "@mori/design";

/** The logos of `kind`'s engine that mori can draw. */
const logos = (kind: string): ReadonlyArray<LogoName> =>
  Engines.find(kind)?.logos.filter(isLogo) ?? [];

/**
 * The logo of the engine a composite cell's marker names, its first, such as DuckDB
 * for `sql`. Markers that name no engine, such as `md`, have none.
 */
export const cellLogo = (marker: string): LogoName | undefined => logos(marker)[0];

/** The display name of a composite cell's marker kind. */
export function cellEngineLabel(kind: string): string {
  const logo = cellLogo(kind);

  return logo !== undefined
    ? logoLabel(logo)
    : kind === "md"
      ? "Markdown"
      : kind === "link"
        ? "Link"
        : (Engines.find(kind)?.name ?? `%%${kind}`);
}

/**
 * The name and logos of the engine a host serves, such as `sql`. A composite host has
 * no logos of its own, and a host of an engine mori does not register is a custom host.
 */
export function engineOf(kind: string): Engine {
  const engine = Engines.find(kind === "javascript" ? "js" : kind);

  return engine !== undefined
    ? { id: engine.kind, label: engine.name, logos: logos(engine.kind) }
    : kind === "compose"
      ? { id: "compose", label: "Composite", logos: [] }
      : {
          id: "other",
          label: kind === "unknown" || kind === "other" ? "Custom host" : kind,
          logos: [],
        };
}

/**
 * The logo of the file format a document's path names, among the logos of the engine
 * whose extensions include it: the logo whose name begins the extension or that the
 * extension begins, such as SQLite for `.sqlite3` or Python for `.py`, or else that
 * engine's last logo.
 */
export function notebookFileLogo(path: string): LogoName | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  const engine = Engines.engines.find((candidate) =>
    candidate.extensions.some((known) => known.toLowerCase() === extension),
  );

  if (engine === undefined || extension === undefined) {
    return undefined;
  }

  const drawn = logos(engine.kind);

  return (
    drawn.find((logo) => extension.startsWith(logo) || logo.startsWith(extension)) ??
    drawn.at(-1)
  );
}
