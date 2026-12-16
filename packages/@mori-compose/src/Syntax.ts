/**
 * Describes composite cells for clients by handing each body to the describer of the
 * engine its marker names.
 *
 * A body reads as its engine's own host reads it, and Python, marked or not, by the
 * marimo convention. Ranges an engine reports for a body move down past the marker
 * line. Markdown and link cells have no parameters and are never manual.
 *
 * @module
 */
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import type * as Syntax from "@mori/protocol/Syntax";
import * as Engines from "./Engines.ts";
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

/**
 * The syntax a composite document declares, whose unmarked cells are Python, with
 * `describers` describing each engine's bodies by kind.
 */
export const make = (
  describers: ReadonlyMap<string, (code: string) => Syntax.Description>,
) => ({
  language: MarimoSyntax.language,
  describe: (code: string): Syntax.Description => {
    const parsed = Grammar.parse(code);

    switch (parsed.kind) {
      case "python":
        return shifted(MarimoSyntax.describe(parsed.body), parsed);
      case "md":
        return plain("markdown");
      case "link":
      case null:
        return plain("plaintext");
      default: {
        const describe = describers.get(parsed.kind);

        return describe === undefined
          ? plain(Engines.find(parsed.kind)?.language ?? "plaintext")
          : shifted(describe(parsed.body), parsed);
      }
    }
  },
});
