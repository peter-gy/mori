/**
 * The code someone typed into a notebook that is gone, to copy before they leave.
 *
 * It shows nothing when every change was sent.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Icon } from "@mori/design";
import * as Table from "@mori/view/Table";
import { Schema } from "effect";
import { notice } from "../../components/Notice.ts";
import * as Drafts from "./Drafts.ts";

const KeptDraftsMessage = UiSchema.TaggedEnum({
  ClickedCopy: { label: Schema.String, code: Schema.String },
  SucceededCopy: { label: Schema.String },
  FailedCopy: { message: Schema.String },
});

/** Lists the unsent code of the notebook at `address`, with a button that copies each. */
export const KeptDrafts = Html.component({
  name: "KeptDrafts",
  props: Schema.Struct({ address: Drafts.Address }),
  model: Schema.Null,
  message: KeptDraftsMessage,
  reads: { drafts: Drafts.Drafts },
})
  .make({
    init: () => null,
    update: {
      ClickedCopy: ($, { label, code }) =>
        $.run(
          Table.Copy.make({ value: code }).pipe(
            Command.match({
              onSuccess: () => KeptDraftsMessage.SucceededCopy({ label }),
              onFailure: ({ message }) => KeptDraftsMessage.FailedCopy({ message }),
            }),
          ),
        ),
      SucceededCopy: ($, { label }) =>
        $.send(
          ToastProvider,
          notice({ id: "draft-copied", title: `Copied the code of ${label}` }),
        ),
      FailedCopy: ($, { message }) =>
        $.send(
          ToastProvider,
          notice({
            id: "draft-copy-failed",
            title: "Couldn't copy the code",
            description: message,
            type: "error",
          }),
        ),
    },
    view: (h) => {
      const drafts = [...Drafts.at(h.reads.drafts, h.props.address)];

      return drafts.length === 0
        ? h.div.attr("hidden", "")
        : h.section
            .class("kept-drafts")
            .attr("aria-label", "Code you have not sent")
            .children(
              h.p
                .class("md-caption")
                .children("You typed this code and it never reached the document."),
              drafts.map(([cell, { label, code }]) =>
                h.article
                  .key(cell)
                  .class("kept-draft")
                  .attr("aria-label", label)
                  .children(
                    h.header.class("kept-draft-head").children(
                      h.span.class("md-mono").children(label),
                      Button(h, { variant: "quiet", size: "sm" })
                        .attr("aria-label", `Copy the code of ${label}`)
                        .on("click", KeptDraftsMessage.ClickedCopy({ label, code }))
                        .children(Icon(h, "copy", 14), "Copy"),
                    ),
                    h.pre.class("md-code kept-draft-code").children(code),
                  ),
              ),
            );
    },
  })
  .pipe(Component.provide(Table.Copy.layer));
