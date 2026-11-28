/**
 * Colors, tables, and media rendering for the `mori` command's output.
 *
 * Color follows the terminal: it is on for a TTY unless `NO_COLOR` is set, and
 * `FORCE_COLOR` turns it on elsewhere.
 *
 * @module
 */
import * as NodeUtil from "node:util";
import type { MediaOutput } from "@marimo-team/client/protocol";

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
  return color ? `\u001b[${codes[style]}m${text}\u001b[0m` : text;
}

const visible = NodeUtil.stripVTControlCharacters;

/** Lays rows out in columns under a dim header. */
export function table(
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => visible(row[column] ?? "").length)),
  );

  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, column) =>
        column === cells.length - 1
          ? cell
          : cell + " ".repeat((widths[column] ?? 0) - visible(cell).length),
      )
      .join("  ")
      .trimEnd();

  return [paint("dim", line(header)), ...rows.map(line)].join("\n");
}

/** A Media value as terminal text: HTML loses its tags and JSON is indented. */
export function media(value: MediaOutput | null | undefined): string {
  if (value === null || value === undefined) {
    return paint("dim", "(no output)");
  }
  const { mimetype, data } = value;

  if (mimetype === "application/json" || mimetype.endsWith("+json")) {
    try {
      return JSON.stringify(JSON.parse(data), null, 2);
    } catch {
      return data;
    }
  }

  if (mimetype === "text/html") {
    return data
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
    return data;
  }

  return paint("dim", `(${mimetype}, ${data.length} bytes)`);
}

/** Shortens text to one line of at most `width` characters. */
export function clip(text: string, width = 72): string {
  const line = text.replaceAll(/\s+/g, " ").trim();

  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}
