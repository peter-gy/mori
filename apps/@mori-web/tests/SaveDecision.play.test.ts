import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { UiSchema } from "effect/ui";
import { Locator, TestHost } from "effect/ui/testing";
import { expect, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import { Deferred, Effect, Exit, Layer, Schema } from "effect";
import * as Bridge from "../src/agent/Bridge.ts";
import {
  SaveDecisionDialog,
  SaveDecisionProvider,
  decide,
  withdraw,
} from "../src/components/SaveDecision.ts";

const target = { host: "example", notebook: "n1" };

/** A save the host answered with a decision, explained by `detail`. */
const conflict = (detail: string) =>
  new Notebook.OperationFailed({
    operation: "notebook.save",
    status: 409,
    title: "Decision required",
    detail,
    cell: null,
    current: null,
    decisions: [
      {
        id: "file",
        prompt: "The file changed on disk",
        options: [
          { id: "reload", label: "Reload" },
          { id: "overwrite", label: "Overwrite" },
        ],
      },
    ],
  });

const RequesterMessage = UiSchema.TaggedEnum({
  ClickedConflict: { name: Schema.String },
  ClickedAgentConflict: {},
  ClickedWithdraw: {},
});

/** Stands in for a view whose saves fail: each button reports one conflict. */
const Requester = Html.component({
  name: "Requester",
  model: Schema.Null,
  message: RequesterMessage,
}).make({
  init: () => null,
  update: {
    ClickedConflict: ($, { name }) =>
      $.send(
        SaveDecisionProvider,
        decide(target, `etag-${name}`, conflict(`Conflict ${name}`)),
      ),
    // An agent's save carries the number of the question it waits on.
    ClickedAgentConflict: ($) =>
      $.send(
        SaveDecisionProvider,
        decide(target, "etag-agent", conflict("Conflict from an agent"), 7),
      ),
    // The agent stopped waiting, as when it cancelled its call.
    ClickedWithdraw: ($) => $.send(SaveDecisionProvider, withdraw(7)),
  },
  view: (h) =>
    h.div.children(
      h.button.on("click", RequesterMessage.ClickedAgentConflict()).children("Agent"),
      h.button.on("click", RequesterMessage.ClickedWithdraw()).children("Withdraw"),
      h.button
        .on("click", RequesterMessage.ClickedConflict({ name: "A" }))
        .children("A"),
      h.button
        .on("click", RequesterMessage.ClickedConflict({ name: "B" }))
        .children("B"),
    ),
});

const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    ToastProvider(h, {
      props: { timeout: 6000, limit: 3 },
      view: () =>
        SaveDecisionProvider(h, {
          props: {},
          view: () => h.div.children(Requester(h, {}), SaveDecisionDialog(h, {})),
        }),
    }),
});

const button = (name: string) => HtmlLocator.role("button", { name });
const explained = (detail: string) => Locator.text(detail);

/** Each save the dialog sends, held until the test settles it. */
const saves: Array<Deferred.Deferred<string, Notebook.OperationFailed>> = [];

/** The answers the dialog gave agents' questions. */
const answers: Array<{ readonly id: number; readonly answer: Bridge.Answer }> = [];

const layer = Layer.mergeAll(
  Bridge.AnswerAgent.toLayer((answered) =>
    Effect.sync(() => {
      answers.push(answered);
    }),
  ),
  Notebook.Save.toLayer(() =>
    Effect.suspend(() => {
      const save = Deferred.makeUnsafe<string, Notebook.OperationFailed>();
      saves.push(save);
      return Deferred.await(save);
    }),
  ),
  Layer.succeed(Html.Host, {
    focus: () => {},
    blur: () => {},
    scrollIntoView: () => {},
    measure: () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    }),
    select: () => {},
    requestSubmit: () => false,
    showPicker: () => false,
  }),
).pipe(Layer.provideMerge(TestHost.layer()));

/** Settles the save the dialog sent last. */
const settle = (exit: Exit.Exit<string, Notebook.OperationFailed>) =>
  Effect.suspend(() => {
    const save = saves.at(-1);
    if (save === undefined) {
      return Effect.die(new Error("The dialog sent no save"));
    }
    return Deferred.done(save, exit);
  });

it.layer(layer, { buildPerTest: true })("the save decision dialog", (it) => {
  it.effect(
    "keeps a newer conflict open when an earlier decision's save succeeds",
    () =>
      Effect.gen(function* () {
        saves.length = 0;
        const play = yield* HtmlPlay.make(Page, {});

        yield* play.click(button("A"));
        yield* play.click(button("Overwrite"));
        yield* play.click(button("B"));
        yield* play.expect(explained("Conflict B")).toExist();
        yield* settle(Exit.succeed("etag-saved"));

        yield* play.expect(explained("Conflict B")).toExist();
      }),
  );

  it.effect(
    "asks again when the save with the picked option needs another decision",
    () =>
      Effect.gen(function* () {
        saves.length = 0;
        const play = yield* HtmlPlay.make(Page, {});

        yield* play.click(button("A"));
        yield* play.click(button("Overwrite"));
        yield* settle(Exit.fail(conflict("Conflict again")));

        yield* play.expect(explained("Conflict again")).toExist();
      }),
  );

  it.effect("shows the conflict copy a save kept exactly as the host named it", () =>
    Effect.gen(function* () {
      saves.length = 0;
      const play = yield* HtmlPlay.make(Page, {});
      const detail =
        "The document's file changed on disk since it was read. Another program's version is kept in `notes/Alice`s notes.js.7a6d27841c96eeba.conflict`.";

      yield* play.click(button("A"));
      yield* play.click(button("Overwrite"));
      yield* settle(Exit.fail(conflict(detail)));

      yield* play.expect(explained(detail)).toExist();
    }),
  );

  it.effect("answers an agent's save with the save the person finished", () =>
    Effect.gen(function* () {
      saves.length = 0;
      answers.length = 0;
      const play = yield* HtmlPlay.make(Page, {});

      yield* play.click(button("Agent"));
      yield* play.expect(explained("Conflict from an agent")).toExist();
      yield* play.click(button("Overwrite"));
      yield* settle(Exit.succeed("etag-saved"));

      yield* play.expect(explained("Conflict from an agent")).toBeAbsent();
      expect(answers).toEqual([
        {
          id: 7,
          answer: {
            _tag: "Confirmed",
            result: { saved: true, document: { etag: "etag-saved" } },
          },
        },
      ]);
    }),
  );

  it.effect("answers an agent's save as declined when the person keeps editing", () =>
    Effect.gen(function* () {
      answers.length = 0;
      const play = yield* HtmlPlay.make(Page, {});

      yield* play.click(button("Agent"));
      yield* play.click(button("Keep editing"));

      yield* play.expect(explained("Conflict from an agent")).toBeAbsent();
      expect(answers).toEqual([{ id: 7, answer: { _tag: "Declined" } }]);
    }),
  );

  it.effect("closes an agent's dialog when the agent withdraws its question", () =>
    Effect.gen(function* () {
      answers.length = 0;
      const play = yield* HtmlPlay.make(Page, {});

      yield* play.click(button("Agent"));
      yield* play.expect(explained("Conflict from an agent")).toExist();
      yield* play.click(button("Withdraw"));

      yield* play.expect(explained("Conflict from an agent")).toBeAbsent();
      expect(answers).toEqual([]);
    }),
  );

  it.effect(
    "answers with the saved file when the person closes a dialog that saves",
    () =>
      Effect.gen(function* () {
        saves.length = 0;
        answers.length = 0;
        const play = yield* HtmlPlay.make(Page, {});

        yield* play.click(button("Agent"));
        yield* play.click(button("Overwrite"));
        yield* play.click(button("Keep editing"));
        yield* play.expect(explained("Conflict from an agent")).toBeAbsent();
        expect(answers).toEqual([]);
        yield* settle(Exit.succeed("etag-saved"));

        expect(answers).toEqual([
          {
            id: 7,
            answer: {
              _tag: "Confirmed",
              result: { saved: true, document: { etag: "etag-saved" } },
            },
          },
        ]);
      }),
  );

  it.effect(
    "answers with the saved file when a newer conflict replaces a dialog that saves",
    () =>
      Effect.gen(function* () {
        saves.length = 0;
        answers.length = 0;
        const play = yield* HtmlPlay.make(Page, {});

        yield* play.click(button("Agent"));
        yield* play.click(button("Overwrite"));
        yield* play.click(button("A"));
        yield* play.expect(explained("Conflict A")).toExist();
        yield* settle(Exit.succeed("etag-saved"));

        yield* play.expect(explained("Conflict A")).toExist();
        expect(answers).toEqual([
          {
            id: 7,
            answer: {
              _tag: "Confirmed",
              result: { saved: true, document: { etag: "etag-saved" } },
            },
          },
        ]);
      }),
  );

  it.effect("answers that the file may be written when the save's reply is lost", () =>
    Effect.gen(function* () {
      saves.length = 0;
      answers.length = 0;
      const play = yield* HtmlPlay.make(Page, {});

      yield* play.click(button("Agent"));
      yield* play.click(button("Overwrite"));
      yield* settle(
        Exit.fail(
          new Notebook.OperationFailed({
            operation: "notebook.save",
            status: 0,
            title: "The host could not be reached",
            detail: null,
            cell: null,
            current: null,
            decisions: [],
          }),
        ),
      );

      expect(answers).toMatchObject([
        { id: 7, answer: { _tag: "Confirmed", result: { outcome: "unknown" } } },
      ]);
    }),
  );
});
