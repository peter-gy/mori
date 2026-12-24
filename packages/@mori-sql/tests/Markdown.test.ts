/** The HTML of Markdown cells. */
import { expect, it } from "vite-plus/test";
import { markdown } from "../src/internal/markdown.ts";

it("emphasizes marked words and leaves names and arithmetic alone", () => {
  for (const [source, html] of [
    ["join user_id and order_id", "join user_id and order_id"],
    ["my_table_name, __init__", "my_table_name, <strong>init</strong>"],
    ["2 * 3 * 4 and 2 ** 3 ** 4", "2 * 3 * 4 and 2 ** 3 ** 4"],
    ["_a b_, *c*, (_d_)", "<em>a b</em>, <em>c</em>, (<em>d</em>)"],
    [
      "__order_id__ is **the *key***",
      "<strong>order_id</strong> is <strong>the <em>key</em></strong>",
    ],
    ["`user_id_x` *", "<code>user_id_x</code> *"],
  ]) {
    expect(markdown(source ?? "")).toBe(`<p>${html}</p>`);
  }
});
