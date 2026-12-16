/**
 * The logos and names the web app shows for cells and files, from the registered
 * engines' declarations.
 *
 * @module
 */
import * as Engines from "@mori/compose/Engines";
import { isLogo, logoLabel } from "@mori/design";
import type { LogoName } from "@mori/design";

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
 * The logo of the file format a document's path names: the logo of the engine whose
 * extensions include it whose name begins the extension, such as SQLite for
 * `.sqlite3`, or else that engine's last logo.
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

  return drawn.findLast((logo) => extension.startsWith(logo)) ?? drawn.at(-1);
}
