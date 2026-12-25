/**
 * What coming back to a page with the browser's Back button brings back. The router saves
 * what a page holds as it is left, and the work it had started ends with it.
 */
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Router } from "effect/ui";
import { Locator } from "effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import type * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import * as Bridge from "../src/agent/Bridge.ts";
import * as App from "../src/App.ts";
import { wide } from "../src/components/Frame.ts";
import { AppRoute } from "../src/routes.ts";
import { database, graph } from "../src/views/registry.ts";
import { host, props } from "./host.ts";
import { forecast } from "./notebooks.ts";

const views = [graph, database] as const;
const Web = App.makeNoDeps<View.Requirements<(typeof views)[number]>>(views);
const live = forecast(["current", "current", "current"]);

const router = Router.Router;
const open = () => HtmlPlay.make(Web, props);
/** The app in a window with room for one view. */
const phone = () =>
  HtmlPlay.make(
    Web,
    Effect.map(props, (shown) => ({
      ...shown,
      initialRoom: { ...wide, compact: true },
    })),
  );
/** Leaves for the list of hosts, and waits until it has read them. */
const leave = Effect.fnUntraced(function* (
  play: Effect.Success<ReturnType<typeof open>>,
) {
  yield* Effect.flatMap(router, ({ push }) => push(AppRoute.Launcher()));
  yield* play.expect(HtmlLocator.role("link", { name: /^forecast/ })).toExist();
});
const back = Effect.flatMap(router, (service) => service.back);

const nudged = host("/h/py/n/n1?panes=graph");
const silent = Notebook.Edit.toLayer(() => Effect.never);
const sql = Layer.mergeAll(
  Notebook.SqlCatalog.toLayer(() =>
    Effect.succeed({
      dialect: "duckdb",
      version: "1",
      schemas: ["main"],
      relations: [
        {
          schema: "main",
          name: "sales",
          kind: "table" as const,
          reference: "sales",
          columns: [],
          definition: "",
          cell: null,
        },
      ],
    }),
  ),
  Notebook.ScratchRun.toLayer(() => Stream.empty),
  Notebook.Execute.toLayer(() => Effect.never),
  Gateway.layer({ origin: "http://127.0.0.1:9" }),
);

it.layer(Layer.provideMerge(Layer.merge(sql, silent), nudged.layer), {
  buildPerTest: true,
})("Coming back to a document", (it) => {
  it.effect("keeps the hint's last number through leaving the document", () =>
    Effect.gen(function* () {
      const play = yield* open();
      const increase = HtmlLocator.role("button", { name: "Increase growth" });
      yield* play.click(increase);
      yield* play.click(increase);
      yield* leave(play);
      yield* back;
      yield* play.expect(increase).toBeDisabled(false);
      yield* play.expect(Locator.text("0.096")).toExist();
    }),
  );

  it.effect("offers an agent the document's operations again", () =>
    Effect.gen(function* () {
      const play = yield* open();
      const bridge = yield* Bridge.Bridge;
      const offered = (route: string) =>
        Bridge.offers(bridge, route).pipe(
          Stream.runHead,
          Effect.map(Option.map((operations) => operations.size)),
          Effect.timeoutOption("1 second"),
          Effect.map(Option.flatten),
        );
      const document = Bridge.workspaceRoute({ host: "py", notebook: "n1" });
      const count = Option.some(live.operations.length);
      assert.deepStrictEqual(yield* offered(document), count);
      yield* leave(play);
      yield* back;
      yield* play.expect(HtmlLocator.role("region", { name: "Graph view" })).toExist();
      assert.deepStrictEqual(yield* offered(document), count);
      yield* Effect.flatMap(router, (service) => service.forward);
      yield* play.expect(HtmlLocator.role("link", { name: /^forecast/ })).toExist();
      assert.isTrue(Option.isSome(yield* offered(Bridge.launcherRoute)));
    }),
  );
});

const queried = host("/h/py/n/n1?panes=database", {
  ...live,
  operations: ["mori.sql.catalog", "runtime.execute"],
});

it.layer(Layer.provideMerge(sql, queried.layer), { buildPerTest: true })(
  "Coming back to a database",
  (it) => {
    it.effect("runs a preview again after one whose answer was left behind", () =>
      Effect.gen(function* () {
        const play = yield* open();
        const submitting = Locator.text("Submitting SQL…");
        const preview = HtmlLocator.role("button", { name: "Preview rows" });
        const relation = HtmlLocator.role("button", { name: /^sales/ });
        yield* play.click(relation);
        yield* play.click(preview);
        yield* play.expect(submitting).toExist();
        yield* leave(play);
        yield* back;
        yield* play.expect(submitting).toBeAbsent();
        // The address names the relation, so it is open again.
        yield* play.click(preview);
        yield* play.expect(submitting).toExist();
      }),
    );

    const list = HtmlLocator.role("button", { name: /^sales/ });
    const heading = HtmlLocator.role("heading", { name: "sales" });
    const index = Effect.map(router, (service) => service.location().index);
    it.effect("closes a relation on a phone before it leaves the document", () =>
      Effect.gen(function* () {
        const play = yield* phone();
        const start = yield* index;
        yield* play.click(list);
        yield* play.expect(heading).toExist();
        assert.strictEqual(yield* index, start + 1);
        yield* back;
        yield* play.expect(heading).toBeAbsent();
        yield* play.expect(list).toExist();

        // The button undoes the step it closes, so Back needs no extra press.
        yield* play.click(list);
        yield* play.click(HtmlLocator.role("button", { name: "All relations" }));
        yield* play.expect(heading).toBeAbsent();
        assert.strictEqual(yield* index, start);
      }),
    );

    it.effect("keeps one history entry while relations open beside the list", () =>
      Effect.gen(function* () {
        const play = yield* open();
        const start = yield* index;
        yield* play.click(list);
        yield* play.expect(heading).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Close relation" }));
        yield* play.expect(heading).toBeAbsent();
        assert.strictEqual(yield* index, start);
      }),
    );
  },
);
