import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as Notebook from "@mori/view/Notebook";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { InputPrompt } from "../src/views/inputs/InputPrompt.ts";

const target = { host: "py", notebook: "n1" };
const isReply = Schema.is(
  Schema.Struct({ input: Schema.String, value: Schema.Redacted(Schema.String) }),
);

const props = (password: boolean) => ({
  target,
  writable: true,
  ready: true,
  input: {
    id: "i1",
    seq: 1,
    prompt: password ? "Password: " : "Name? ",
    password,
    status: "pending" as const,
  },
});

describe("InputPrompt", () => {
  it.effect("answers the input with the text as typed, once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InputPrompt, props(false));
      const field = HtmlLocator.role("textbox", { name: "Name?" });

      s.type(field, "Ada ")
        .submit(field)
        .keepPending(Notebook.Reply)
        .submit(field)
        .expectExact(Notebook.Reply)
        .expect(field)
        .toBeDisabled();
      const args = s.pending[0]?.command.args;

      if (!isReply(args)) {
        throw new Error("The pending command is not a reply");
      }
      assert.strictEqual(args.input, "i1");
      assert.strictEqual(Redacted.value(args.value), "Ada ");
      s.resolve(Notebook.Reply, undefined)
        .expect(field)
        .toBeAbsent()
        .expect(Locator.text("answered"))
        .toExist();
    }),
  );

  it.effect("renders a pending prompt as waiting when reply is unavailable", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InputPrompt, {
        ...props(false),
        writable: false,
      });

      s.expect(Locator.text("Name?"))
        .toExist()
        .expect(Locator.text("waiting for an answer"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Send" }))
        .toBeAbsent();
    }),
  );

  it.effect("obscures a password as it is typed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InputPrompt, props(true));

      s.expect(HtmlLocator.label("Password:"))
        .toHaveAttribute("type", "password")
        .type(HtmlLocator.label("Password:"), "hunter2")
        .submit(HtmlLocator.label("Password:"))
        .expectExact(Notebook.Reply)
        .resolve(Notebook.Reply, undefined);
    }),
  );
});
