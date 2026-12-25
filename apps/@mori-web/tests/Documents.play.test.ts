/** Unsent work of documents that the app takes away and mounts again in the same page. */
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import * as TabStorage from "@mori/view/TabStorage";
import type * as View from "@mori/view/View";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { vi } from "vite-plus/test";
import * as App from "../src/App.ts";
import { notebook } from "../src/views/registry.ts";
import { storage } from "./browser.ts";
import { host, props } from "./host.ts";

// The providers read the page's own storage.
const kept = storage();
vi.stubGlobal("document", {});
vi.stubGlobal("sessionStorage", kept);
vi.stubGlobal("addEventListener", vi.fn());
vi.stubGlobal("removeEventListener", vi.fn());

const Web = App.makeNoDeps<View.Requirements<typeof notebook>>([notebook]);
const editor = HtmlLocator.role("textbox", { name: "Code of growth" });
const unused = () => Effect.die("This test sends no such command");
const layer = Layer.mergeAll(
  Notebook.SqlCatalog.toLayer(unused),
  Notebook.ScratchRun.toLayer(() => Stream.empty),
  Notebook.CommitBinding.toLayer(unused),
  Notebook.Execute.toLayer(unused),
  Notebook.PreviewSqlDraft.toLayer(unused),
  Gateway.layer({ origin: "http://127.0.0.1:9" }),
  Layer.succeed(TabStorage.TabStorage, kept),
).pipe(Layer.provideMerge(host("/h/py/n/n1?panes=notebook").layer));

it.layer(layer, { buildPerTest: true })("Documents mounted twice in a page", (it) => {
  it.effect("start the second time from what was typed the first time", () =>
    Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Web, props);
          yield* play.type(editor, "growth = 0.5");
        }),
      );
      const play = yield* HtmlPlay.make(Web, props);
      yield* play.expect(editor).toHaveValue("growth = 0.5");
    }),
  );
});
