import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import type * as Protocol from "@mori/core/Protocol";
import * as Bundle from "@mori/protocol/Bundle";
import * as Chart from "@mori/design/Chart";
import { cellFile, open, result, until } from "@mori/core/testing/Served";
import type { Notebook, Opened, State } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

/** The output of the execution a scratch run made. */
const shown = (state: State, run: Protocol.Run) =>
  state.outputs.find(
    (item) =>
      item.execution_id ===
      state.executions.find((execution) => execution.run_id === run.id)?.id,
  )?.media?.data;

describe("evaluation", () => {
  let s: Opened;
  let notebook: Notebook;

  beforeEach(async () => {
    s = await open(implementation, {
      "cells.js": notebookFile({ base: "const base = 10;" }),
    });
    notebook = await s.notebook("cells.js");
    await notebook.start();
  });

  afterEach(async () => {
    await s.close();
  });

  const evaluate = async (id: string, code: string) => {
    await notebook.add(id, code);
    await notebook.run(id);

    return result(await notebook.state(), id);
  };

  it("shows the last expression as media by kind of value", async () => {
    expect((await evaluate("number", "base * 4.2")).output).toEqual({
      mimetype: "text/plain",
      data: "42",
    });
    expect((await evaluate("text", '"plain " + base')).output).toEqual({
      mimetype: "text/plain",
      data: "plain 10",
    });
    expect(
      (await evaluate("object", "({ base, nested: { list: [1, 2n] } })")).output,
    ).toEqual({
      mimetype: "application/json",
      data: '{"base":10,"nested":{"list":[1,2]}}',
    });
    expect((await evaluate("map", "new Map([[1, 'one']])")).output).toEqual({
      mimetype: "text/plain",
      data: "Map(1) { 1 => 'one' }",
    });
    expect((await evaluate("assigned", "const quiet = 1;")).output).toBeNull();
  });

  it("renders rows of objects as a table of at most 50 rows", async () => {
    const table = await evaluate(
      "rows",
      "Array.from({ length: 60 }, (_, i) => ({ id: i, name: '<b>' + i, share: i / 7 }))",
    );

    expect(table.output?.mimetype).toBe("text/html");
    expect(table.output?.data).toContain(">share</th>");
    expect(table.output?.data).toContain("&lt;b&gt;3</td>");
    expect(table.output?.data).toContain("0.42857142857142855</td>");
    expect(table.output?.data).toContain("60 rows × 3 columns, showing the first 50");
    expect(table.output?.data.match(/<tr>/g)).toHaveLength(51);
  });

  it("renders Markdown, HTML, SVG, and charts from the built-in helpers", async () => {
    const markdown = await evaluate("markdown", "md`# Total ${base}\n\n- **bold**`");

    expect(markdown.output?.mimetype).toBe("text/html");
    expect(markdown.output?.data).toContain("<h1>Total 10</h1>");
    expect(markdown.output?.data).toContain("<strong>bold</strong>");
    expect((await evaluate("markup", "html`<p>${'<i>'}</p>`")).output?.data).toBe(
      "<p>&lt;i&gt;</p>",
    );
    expect(
      (await evaluate("nested", "html`<div>${md`*hi*`}</div>`")).output?.data,
    ).toContain("<em>hi</em>");
    expect(
      (
        await evaluate(
          "shape",
          'svg`<svg viewBox="0 0 2 2"><circle r="${base}"/></svg>`',
        )
      ).output?.data,
    ).toBe(`<svg viewBox="0 0 2 2">${Chart.style}<circle r="10"/></svg>`);
    const rows = "[{ k: 'a', v: 3, w: 1 }, { k: 'b', v: 5, w: 2 }]";

    for (const kind of ["bar", "line", "scatter"]) {
      const chart = await evaluate(
        kind,
        `chart.${kind}(${rows}, { x: "k", y: ["v", "w"], title: "Chart <${kind}>" })`,
      );

      // Stock clients draw the HTML, and the SVG beside it draws as an image.
      const shown =
        chart.output === null ? undefined : Bundle.representations(chart.output);
      const html = shown?.get("text/html") ?? "";
      expect(shown?.get("image/svg+xml")).toBe(html);
      expect(html).toMatch(/^<svg /);
      expect(html).toContain("Chart &lt;" + kind + "&gt;");
      // Every mark wears a theme color, which the carried stylesheet themes.
      const colors = new Set(
        Array.from(
          html.matchAll(/\s(?:fill|stroke)="(#[0-9a-f]{6})"/g),
          (match) => match[1],
        ),
      );
      expect(html).toContain(Chart.style);
      expect(colors).toContain(Chart.light.ink);
      expect(colors).toContain(Chart.light.series[0]);
      expect(colors).toContain(Chart.light.series[1]);
      expect(
        [...colors].filter(
          (color) =>
            !Object.values(Chart.light)
              .flat()
              .includes(color ?? ""),
        ),
      ).toEqual([]);
    }

    expect((await evaluate("misuse", "chart.bar(3, {})")).outcome).toMatchObject({
      kind: "failed",
      error: { name: "TypeError" },
    });
  });

  it("captures each execution's console", async () => {
    const logged = await evaluate(
      "logs",
      "console.log('total', base);\nconsole.error('careful');\nprint({ base });",
    );

    expect(logged.console).toBe("total 10\ncareful\n{ base: 10 }\n");
  });

  it("binds public definitions with a type and preview", async () => {
    const bound = await evaluate(
      "defs",
      "const list = [1, 2, 3];\nlet label = 'x';\nfunction twice(n) { return n * 2; }\nclass Box {}\nconst _hidden = 1;\nimplicit = twice(base);",
    );

    expect(bound.variables.map((item) => [item.name, item.type, item.preview])).toEqual(
      [
        ["list", "Array", "[ 1, 2, 3 ]"],
        ["label", "string", "'x'"],
        ["twice", "function", "[Function: twice]"],
        ["Box", "class", "[class Box]"],
        ["implicit", "number", "20"],
      ],
    );
  });

  it("awaits at the top level and shows a promised result", async () => {
    const awaited = await evaluate(
      "later",
      "const later = await new Promise((resolve) => setTimeout(() => resolve(base), 5));\nPromise.resolve(later + 1)",
    );

    expect(awaited.variables[0]?.preview).toBe("10");
    expect(awaited.output?.data).toBe("11");
  });

  it("fails with the error's name, message, line, and traceback, and skips readers", async () => {
    await notebook.add("broken", "const value = 1;\n  null.boom;");
    await notebook.add("reader", "value + 1");
    const run = await notebook.run("broken");
    const state = await notebook.state();
    const failed = result(state, "broken").outcome;

    expect(run.state).toMatchObject({ outcome: { kind: "failed", message: null } });
    expect(failed).toMatchObject({
      kind: "failed",
      error: {
        kind: "exception",
        name: "TypeError",
        range: { start: { line: 1, character: 2 }, end: { line: 1, character: 12 } },
        traceback: { mimetype: "text/plain" },
      },
    });
    expect(failed?.kind === "failed" ? failed.error.traceback?.data : "").toMatch(
      /^TypeError: .*\n {4}at broken, line 2/,
    );
    expect(result(state, "reader").outcome).toMatchObject({
      kind: "skipped",
      reason: "upstream-failed",
      related: [{ cell_id: "broken" }, { cell_id: "reader" }],
    });
    expect(state.variables.map((item) => item.name)).not.toContain("value");
  });

  it("skips a disabled cell and the cells that read from it", async () => {
    await notebook.client.edit([
      {
        kind: "create_cell",
        cell: { id: "off", code: "const off = 1;", config: { disabled: true } },
      },
      { kind: "create_cell", cell: { id: "after", code: "off + 1" } },
    ]);
    await notebook.run("off");
    const state = await notebook.state();

    expect(result(state, "off").outcome).toMatchObject({
      kind: "skipped",
      reason: "disabled",
    });
    expect(result(state, "after").outcome).toMatchObject({
      kind: "skipped",
      reason: "disabled",
    });
  });

  it("shows values interpolated into Markdown as text", async () => {
    const markdown = await evaluate(
      "escaped",
      "md`**${'<img src=x onerror=alert(1)>'}** ${'*plain*'} ${html`<i>kept</i>`}`",
    );

    expect(markdown.output?.data).toBe(
      '<div class="markdown"><p><strong>&lt;img src=x onerror=alert(1)&gt;</strong> *plain* <i>kept</i></p>\n</div>',
    );
  });

  it("compiles cells whatever names, directives, and final literals they use", async () => {
    expect(
      (await evaluate("handle", "const __mori = 2;\n__mori * base")).output?.data,
    ).toBe("20");
    expect(
      (
        await evaluate(
          "directive",
          "function strict() {\n  'use strict'\n  return this;\n}\nstrict() === undefined",
        )
      ).output?.data,
    ).toBe("true");
    expect((await evaluate("literal", '"only text"')).output?.data).toBe("only text");
  });

  it("refuses assignments to undeclared names inside functions", async () => {
    expect(
      (await evaluate("leak", "function hide() {\n  _hidden = 1;\n}\nhide();")).outcome,
    ).toMatchObject({
      kind: "failed",
      error: {
        kind: "undeclared-assignment",
        range: { start: { line: 1, character: 2 }, end: { line: 1, character: 9 } },
      },
    });
    expect((await evaluate("probe", "typeof _hidden")).output?.data).toBe("undefined");
    expect(
      (
        await evaluate(
          "counter",
          "let count = 0;\nconst bump = () => { count += 1; };\nbump();\ncount",
        )
      ).output?.data,
    ).toBe("1");
  });

  it("writes console output and late errors to the execution that runs the code", async () => {
    await notebook.add("logger", "function report(text) {\n  console.log(text);\n}");
    await notebook.add("caller", "report('from caller');");
    await notebook.add(
      "late",
      "setTimeout(() => {\n  throw new Error('late');\n}, 50);",
    );
    await notebook.add("after", "1");
    await notebook.run("logger");
    await notebook.run("late");
    await notebook.run("after");
    await until(async () => result(await notebook.state(), "late").console !== "");
    const state = await notebook.state();

    expect(result(state, "logger").console).toBe("");
    expect(result(state, "caller").console).toBe("from caller\n");
    expect(result(state, "late").console).toMatch(/^Uncaught Error: late/);
    expect(result(state, "after").console).toBe("");
  });

  it("fails an execution whose error has a name that is not text", async () => {
    expect(
      (await evaluate("odd", "throw Object.assign(new Error('odd'), { name: 42 });"))
        .outcome,
    ).toMatchObject({ kind: "failed", error: { name: "42", message: "odd" } });
    expect((await notebook.runtime())?.state.status).toBe("ready");
  });

  it("starts assigned names in scratch code from the namespace", async () => {
    await notebook.run("base");
    const run = await notebook.execute("base += 1;\nbase");
    const state = await notebook.state();

    expect(shown(state, run)).toBe("11");
    expect(state.variables.find((item) => item.name === "base")?.preview).toBe("10");
  });

  it("publishes no marimo version for the runtime", async () => {
    expect((await notebook.runtime())?.marimo_version).toBeNull();
  });

  it("executes scratch code against the namespace without binding names", async () => {
    await notebook.run("base");
    const run = await notebook.execute(
      "const scratch = base * 3;\nconsole.log(scratch);\nscratch",
    );
    const state = await notebook.state();
    const scratch = state.executions.find((item) => item.run_id === run.id);

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    expect(scratch?.cell_id).toBeNull();
    expect(
      state.outputs.find((item) => item.execution_id === scratch?.id)?.media?.data,
    ).toBe("30");
    expect(state.variables.map((item) => item.name)).toEqual(["base"]);
    expect((await notebook.execute("scratch")).state).toMatchObject({
      outcome: { kind: "failed" },
    });
    expect((await notebook.execute("raise Error")).state).toMatchObject({
      outcome: { kind: "failed" },
    });
  });
});
