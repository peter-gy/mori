/**
 * Colors, tables, and media rendering for the `mori` command's output.
 *
 * Color follows the terminal: it is on for a TTY unless `NO_COLOR` is set, and
 * `FORCE_COLOR` turns it on elsewhere.
 *
 * @module
 */
import * as NodeUtil from "node:util";
import type { MediaOutput } from "@mori/protocol/Schemas";
import * as Json from "@mori/relations/Json";

/** Whether output carries ANSI colors. */
export const color =
  process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0"
    ? true
    : process.env.NO_COLOR === undefined && process.stdout.isTTY === true;

const codes = {
  bold: "1",
  dim: "2",
  red: "31",
  green: "32",
  yellow: "33",
  blue: "34",
  magenta: "35",
  cyan: "36",
} as const;

/** Wraps text in an ANSI style when color is on. */
export function paint(style: keyof typeof codes, text: string): string {
  const safe = terminalText(text);

  return color ? `\u001b[${codes[style]}m${safe}\u001b[0m` : safe;
}

/** Removes terminal controls while preserving line breaks and tabs. */
export const terminalText = (text: string) =>
  NodeUtil.stripVTControlCharacters(text)
    .replaceAll("\r\n", "\n")
    .replaceAll(/\p{Cc}/gu, (char) => (char === "\n" || char === "\t" ? char : ""));

/** Keeps untrusted text on one terminal line. */
export const terminalLabel = (text: string) =>
  terminalText(text).replaceAll(/[\n\t]/g, " ");

/** Lays rows out in columns under a dim header. */
export function table(
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const cells = rows.map((row) => row.map(terminalLabel));
  const widths = header.map((title, column) =>
    Math.max(title.length, ...cells.map((row) => (row[column] ?? "").length)),
  );

  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, column) =>
        column === cells.length - 1
          ? cell
          : cell + " ".repeat((widths[column] ?? 0) - cell.length),
      )
      .join("  ")
      .trimEnd();

  return [paint("dim", line(header)), ...cells.map(line)].join("\n");
}

/** A Media value as terminal text: HTML loses its tags and JSON is indented. */
export function media(value: MediaOutput | null | undefined): string {
  if (value === null || value === undefined) {
    return paint("dim", "(no output)");
  }
  const { mimetype, data } = value;

  if (mimetype === "application/json" || mimetype.endsWith("+json")) {
    try {
      return Json.pretty(data);
    } catch {
      return terminalText(data);
    }
  }

  if (mimetype === "text/html") {
    return terminalText(data)
      .replaceAll(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\s*\/?>/gi, "\n")
      .replaceAll(/<\/t[dh]>/gi, "\t")
      .replaceAll(/<[^>]+>/g, "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim();
  }

  if (mimetype.startsWith("text/")) {
    return terminalText(data);
  }

  return paint("dim", `(${mimetype}, ${data.length} bytes)`);
}

/** Shortens text to one line of at most `width` characters. */
export function clip(text: string, width = 72): string {
  const line = terminalText(text).replaceAll(/\s+/g, " ").trim();

  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}
