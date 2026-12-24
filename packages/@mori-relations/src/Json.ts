/**
 * Reads and lays out JSON text without rounding its numbers, since a JavaScript number
 * holds only 15 to 17 digits and an id can have more.
 *
 * @example
 * ```ts
 * import * as Json from "@mori/relations/Json";
 *
 * Json.pretty('{"id":12345678901234567890}'); // '{\n  "id": 12345678901234567890\n}'
 * ```
 *
 * @module
 */
import * as Rows from "./Rows.ts";

/**
 * The records of a JSON array that holds nothing else, with each number as a
 * {@link Rows.NumberText}, or undefined for other JSON. Throws for text that is not JSON,
 * and where the browser gives no access to a number's digits.
 */
export function records(text: string) {
  const value: unknown = JSON.parse(text, (_key, field: unknown, context) => {
    if (typeof field !== "number") {
      return field;
    }
    if (!context?.source) {
      throw new TypeError("The browser cannot preserve JSON number precision");
    }
    return new Rows.NumberText(context.source);
  });

  return Rows.isRecordArray(value) ? value : undefined;
}

const token = /"(?:[^"\\]+|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g;

/**
 * Lays JSON text out over indented lines, with every number as it is written and every
 * key in its place. Throws for text that is not JSON.
 */
export function pretty(text: string): string {
  JSON.parse(text);
  const tokens = text.match(token) ?? [];
  const parts: Array<string> = [];
  let depth = 0;
  const line = () => "\n" + "  ".repeat(depth);

  for (const [index, written] of tokens.entries()) {
    switch (written) {
      case "{":
      case "[": {
        const next = tokens[index + 1];
        depth++;
        parts.push(written, next === "}" || next === "]" ? "" : line());
        break;
      }
      case "}":
      case "]": {
        const previous = tokens[index - 1];
        depth--;
        parts.push(previous === "{" || previous === "[" ? "" : line(), written);
        break;
      }
      case ",":
        parts.push(written, line());
        break;
      case ":":
        parts.push(": ");
        break;
      default:
        // Escapes such as `\u00e9` show as the character they stand for.
        parts.push(
          written.includes("\\") ? JSON.stringify(JSON.parse(written)) : written,
        );
    }
  }
  return parts.join("");
}
