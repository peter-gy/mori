/** The cue for a column's type drawn before its name. @module */
import type { Html } from "@effect/ui/html";
import { Icon } from "@mori/design";
import { columnKind, glyphs } from "./format.ts";

export const TypeGlyph = <M>(h: Html.H<M>, type: string) => {
  const kind = columnKind(type);
  return h.span
    .class("relation-glyph")
    .attrs({ "aria-hidden": "true", "data-kind": kind })
    .children(
      kind === "date"
        ? Icon(h, "calendar", 12)
        : kind === "time"
          ? Icon(h, "clock", 12)
          : glyphs[kind],
    );
};
