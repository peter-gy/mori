/** Registers a host by its API URL and token. @module */
import { Command, Component, UiSchema } from "effect/ui";
import { Dialog, ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Button, Icon } from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import { Schema } from "effect";
import { notice } from "./Notice.ts";

const AddHostMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Submitted: { url: Schema.String, token: Schema.String, name: Schema.String },
  Added: { name: Schema.String },
  Failed: { reason: Schema.String },
});

const AddHostNoDeps = Html.component({
  name: "AddHost",
  props: Schema.Struct({
    /** Whether a person already pressed the button that stood here, so it starts open. */
    pressed: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean, error: Schema.String }),
  message: AddHostMessage,
  restore: false,
}).make({
  init: ($) => ({ open: $.props.pressed === true, error: "" }),
  update: {
    Opened: () => ({ open: true, error: "" }),
    Closed: ($) => $.evolve({ open: false }),
    Submitted: ($, { url, token, name }) =>
      $.evolve({ error: "" }).run(
        Gateway.AddHost.make({ url, token, name }).pipe(
          Command.match({
            onSuccess: (host) => AddHostMessage.Added({ name: host.name }),
            onFailure: (error) => AddHostMessage.Failed({ reason: error.message }),
          }),
        ),
      ),
    Added: ($, { name }) =>
      $.evolve({ open: false }).send(
        ToastProvider,
        notice({ id: `added:${name}`, title: `Added ${name}`, type: "success" }),
      ),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, { open, error }) => {
    const keep = Popup.keeper(h);

    return Dialog(h, {
      props: { open },
      onEmit: {
        RequestedOpen: () => AddHostMessage.Opened(),
        RequestedClose: () => AddHostMessage.Closed(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.children(
          dialog
            .trigger(Button(h, { variant: "secondary" }).class("add-host"))
            .children(
              Icon(h, "plus"),
              h.span.class("add-host-text").children("Add host"),
            ),
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("md-dialog-backdrop")),
            dialog.popup(h.div.class("md-dialog")).children(
              ...keep("dialog", dialog, () => [
                dialog.title(h.h2.class("md-heading")).children("Add a host"),
                dialog
                  .description(h.p.class("md-caption"))
                  .children(
                    "Any program that serves the marimo host protocol. The token stays in the gateway.",
                  ),
                h.form
                  .class("add-host-form")
                  .on("submit", ({ entries }) => {
                    const field = (name: string) => {
                      const value = entries.find(([key]) => key === name)?.[1];

                      return typeof value === "string" ? value.trim() : "";
                    };

                    return AddHostMessage.Submitted({
                      url: field("url"),
                      token: field("token"),
                      name: field("name"),
                    });
                  })
                  .children(
                    h.label.class("md-field").children(
                      h.span.class("md-field-label").children("API URL"),
                      h.input.class("md-input").attrs({
                        name: "url",
                        required: "",
                        placeholder: "http://127.0.0.1:2718/api/marimo/v1",
                        autocomplete: "off",
                      }),
                    ),
                    h.label.class("md-field").children(
                      h.span.class("md-field-label").children("Token"),
                      h.input.class("md-input").attrs({
                        name: "token",
                        type: "password",
                        required: "",
                        autocomplete: "off",
                      }),
                    ),
                    h.label.class("md-field").children(
                      h.span.class("md-field-label").children("Name"),
                      h.input.class("md-input").attrs({
                        name: "name",
                        placeholder: "Optional",
                        autocomplete: "off",
                      }),
                    ),
                    error !== "" &&
                      h.p.class("form-error").attr("role", "alert").children(error),
                    h.div.class("dialog-actions").children(
                      dialog.close(Button(h, { variant: "quiet" })).children("Cancel"),
                      Button(h, { variant: "primary" })
                        .attr("type", "submit")
                        .disabled(h.isRunning(Gateway.AddHost))
                        .children(
                          h.isRunning(Gateway.AddHost) ? "Adding…" : "Add host",
                        ),
                    ),
                  ),
              ]),
            ),
          ),
        ),
    });
  },
});

/** The launcher's button and dialog for a host the gateway cannot find by itself. */
export const AddHost = AddHostNoDeps.pipe(Component.provide(Gateway.AddHost.layer));
