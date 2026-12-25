/** A text field as high as its text. @module */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

/** Attributes of a field whose text is a value, which a keyboard must not correct. */
export const literalText = {
  autocapitalize: "off",
  autocomplete: "off",
  autocorrect: "off",
  spellcheck: "false",
};

/**
 * Lays `field`, a `textarea` that shows `text`, over a hidden copy of the text, whose
 * wrapped lines give both their height.
 */
export const Grow = <M>(h: Html.H<M>, text: string, field: View.Input<M>) =>
  h.div.class("grow").attr("data-text", text).children(field);
