/**
 * Describes composite cells for clients by handing each body to the parser of the
 * engine its marker names.
 *
 * A `%%sql` body reads as the SQL host reads it, a `%%js` body as the JavaScript host
 * does, a `%%lua` body as the Lua host does, a `%%malloy` body as the Malloy host does,
 * a `%%hurl` body as the Hurl host does, and Python, marked or not, by the marimo
 * convention. Ranges the engine's parser reports for a body move down past the marker
 * line. Markdown and link cells have no parameters and are never manual.
 *
 * @module
 */
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import { implementation as Js } from "@mori/js/host";
import { Analysis as LuaAnalysis } from "@mori/lua";
import { Analysis as HurlAnalysis } from "@mori/hurl";
import { Analysis as MalloyAnalysis } from "@mori/malloy";
import { Analysis as RAnalysis } from "@mori/r";
import type * as Syntax from "@mori/protocol/Syntax";
import { describeSqlCell } from "@mori/sql";
import * as Grammar from "./Grammar.ts";

const plain = (language: string): Syntax.Description => ({
  language,
  parameters: [],
  sql: null,
  manual: false,
});

/** Moves a body's description into the cell's code, below the marker line. */
function shifted(description: Syntax.Description, parsed: Grammar.Parsed) {
  return {
    ...description,
    parameters: description.parameters.map((parameter) => ({
      ...parameter,
      range: Grammar.shift(parameter.range, parsed),
    })),
    sql:
      description.sql === null
        ? null
        : { ...description.sql, range: Grammar.shift(description.sql.range, parsed) },
  };
}

/** Describes one composite cell. */
function describe(code: string): Syntax.Description {
  const parsed = Grammar.parse(code);

  switch (parsed.kind) {
    case "python":
      return shifted(MarimoSyntax.describe(parsed.body), parsed);
    case "sql":
      return shifted(describeSqlCell(parsed.body), parsed);
    case "js":
      return shifted(Js.describe(parsed.body), parsed);
    case "lua":
      return shifted(LuaAnalysis.describe(parsed.body), parsed);
    case "malloy":
      return shifted(MalloyAnalysis.describe(parsed.body), parsed);
    case "hurl":
      return shifted(HurlAnalysis.describe(parsed.body), parsed);
    case "r":
      return shifted(RAnalysis.describe(parsed.body), parsed);
    case "md":
      return plain("markdown");
    case "link":
    case null:
      return plain("plaintext");
  }
}

/** The syntax a composite notebook declares, whose unmarked cells are Python. */
export const syntax = { language: MarimoSyntax.language, describe };
