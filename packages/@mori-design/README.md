# @mori/design

Tokens, type, and styled [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui) primitives for mori's clients, which read as documents on white paper. Surfaces, lines, and text are neutral, white and off-white by day and near-black by night, so a color always says something: Night Pine is the logo and the primary action, seafoam marks controls, data, and running work, and Signal Orange the few states that need attention, such as an outdated result.

```ts
import "@mori/design/style.css";
import { Button, Dot, Icon, Tag } from "@mori/design";

// In a view:
h.div(
  Button(h, { variant: "primary" })
    .on("click", Message.ClickedRunStale())
    .children(Icon(h, "play", 14), "Run stale"),
  Dot(h, "running"),
  Tag(h, "outdated").children("edited"),
);
```

Import `style.css` once in the app's entry module. It loads Inter and JetBrains Mono from the package's `@fontsource-variable` dependencies, so a page loads no fonts from the network. It defines the tokens as custom properties on `:root` and styles the `md-*` classes the view functions emit.

## View functions

Each function takes the caller's `h` and returns the element's builder, so attributes, handlers, and children chain as on any element.

| Function                                                             | Draws                                                                                                                                                                                              |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button(h, { variant, size })`                                       | A `type="button"` button. `variant` is `primary`, `secondary`, `quiet`, `control`, or `accent`, and `quiet` when left out. Keep one `primary` per surface and `accent` for the rare urgent action. |
| `IconButton(h, { label, icon })`                                     | A square icon button named by `label`.                                                                                                                                                             |
| `TipButton(h, { key, props: { label, icon }, onEmit: { Pressed } })` | An icon button that shows `label` in an `effect/ui/kit` `Tooltip`, followed by its shortcut when `keys` is set. `pressed` makes it a toggle with `aria-pressed`. A component, so it takes a key.   |
| `Icon(h, name, size)`                                                | An outlined icon in the current text color, 16 pixels by default. `isIconName` checks a name from data.                                                                                            |
| `Tag(h, tone)` and `Dot(h, tone)`                                    | A rounded label and a 7 pixel dot in a result state's color.                                                                                                                                       |
| `EngineMark(h, engine, size)`                                        | The logos of an engine side by side, from its id, label, and logos, such as DuckDB and SQLite for `sql`. An engine without logos draws as a server.                                                |
| `Logo(h, name, size)`                                                | One logo at `size` pixels in its own colors. `isLogo` tells whether a name, such as one an engine declares, is a logo mori draws, and `logoLabel` names it.                                        |
| `Card(h)`, `Label(h)`, `Kbd(h)`                                      | A white surface with a hairline edge, an uppercase group label, and a key cap. mori's own logo comes from [`@mori/brand`](../@mori-brand/README.md).                                               |

## Logos

The logos keep their own colors, so they sit on a light surface. The Python, JavaScript, C++, R, DuckDB, and SQLite marks are the "original" SVGs from [devicon](https://github.com/devicons/devicon), which releases them under the MIT license kept in [`logos/LICENSE-devicon`](src/logos/LICENSE-devicon).

The marimo mark comes from [marimo](https://github.com/marimo-team/marimo), which releases it under the Apache License 2.0 kept in [`logos/LICENSE-marimo`](src/logos/LICENSE-marimo). It redraws the ring and the "m" of marimo's `MarimoIcon` (`frontend/src/components/icons/marimo-icons.tsx`) in a 24 unit box with rounded coordinates, without the ring's smallest brush specks, and with a slightly heavier ring stroke so it stays legible at 14 pixels.

The [Lua logo](https://commons.wikimedia.org/wiki/File:Lua-Logo.svg) was designed by Alexandre Nakonechnyj, with PostScript by the Lua team and SVG transcription by Lumu. The [attribution](src/logos/NOTICE-lua) accompanies the original SVG.

The Malloy mark is the four-stripe logo from the [Malloy VS Code extension](https://github.com/malloydata/malloy-vscode-extension) (`img/icon.svg`), with its paths and colors unchanged in a square box. The Malloy project releases it under the MIT license kept in [`logos/LICENSE-malloy`](src/logos/LICENSE-malloy).

The Hurl mark is the two-arrow icon from [Hurl](https://github.com/Orange-OpenSource/hurl) (`art/logo-icon.svg`), with its paths and color unchanged in a square box. Orange releases it with Hurl under the Apache License 2.0 kept in [`logos/LICENSE-hurl`](src/logos/LICENSE-hurl).

The Mojo icon is the flame icon from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (`icons/mojo.svg`), with its path and color unchanged in its square box. Material Extensions releases it under the MIT license kept in [`logos/LICENSE-material-icon-theme`](src/logos/LICENSE-material-icon-theme).

The names and marks belong to their projects and identify what runs each engine. The web build ships the marks’ and fonts’ license texts in `THIRD-PARTY-NOTICES.txt`.

## Result states

Every view colors a cell's state with the same `Tone`, and `--tone-<state>` and `--tone-<state>-wash` hold the colors. A mark that stays on screen while a result is current, such as the notebook's gutter, uses `--tone-current-quiet`, so the states that need attention are the ones the eye finds.

| Tone         | Color                   | Meaning                                                |
| ------------ | ----------------------- | ------------------------------------------------------ |
| `current`    | Night Pine `#0f2a23`    | The result describes the notebook as it is.            |
| `outdated`   | Signal Orange `#ec652b` | Code or a value upstream changed since the result ran. |
| `queued`     | Seafoam outline         | A run will execute the cell.                           |
| `running`    | Seafoam `#36a37c`       | The cell is executing.                                 |
| `failed`     | Brick `#c2391f`         | The latest execution raised an error.                  |
| `cancelled`  | Grey `#9b9d9b`          | The run was cancelled before the cell finished.        |
| `unexecuted` | Grey outline `#9b9d9b`  | No execution produced a result.                        |

Running seafoam is deepened from `#44b48b` to reach 3:1 against white, so a mark reads on its own.

## Charts

`@mori/design/Chart` holds the colors every chart and drawing mori makes is drawn in, for the light and the dark theme. JavaScript's `chart` helpers and `chart.colors`, C++'s `plot`, the Lua prelude's `draw` colors, and Vega and Vega-Lite charts read them here.

```ts
import * as Chart from "@mori/design/Chart";

const bar = `<rect width="40" height="20" fill="${Chart.light.series[0]}"/>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg">${Chart.style}${bar}</svg>`;
```

A chart writes each color as its light value in a `fill` or `stroke` attribute and carries `Chart.style`, a `<style>` element whose rules match those values and give them their dark values under `@media (prefers-color-scheme: dark)`. One SVG then shows in the reader's theme wherever it appears: as an `<img>` in a cell or a canvas card, inline in a sandboxed output frame, which carries the same rules for HTML outputs such as a Python cell's SVG, or as a file opened on its own. `@mori/render` resolves the media query for the theme it draws before resvg rasterizes an SVG, so an agent's dark render matches the dark web. A color outside the theme stays as its author wrote it in both themes. Raster images, such as matplotlib figures, keep their own colors and sit on a white sheet in the dark theme.

| Token    | Role                                                          | Light                                                                           | Dark                                                                            |
| -------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `ink`    | Titles, strong labels, a drawing's default mark               | `#0f2a23`                                                                       | `#e3e9db`                                                                       |
| `text`   | Labels and notes                                              | `#38433e`                                                                       | `#c0cbc2`                                                                       |
| `muted`  | Tick labels, legends, captions                                | `#68736d`                                                                       | `#8d9b93`                                                                       |
| `axis`   | Baselines, a zero line, tick marks                            | `#b4beb7`                                                                       | `#43574d`                                                                       |
| `grid`   | Gridlines                                                     | `#e6ebe6`                                                                       | `#20332c`                                                                       |
| `wash`   | A quiet panel or band behind marks                            | `#f2f6f0`                                                                       | `#182a23`                                                                       |
| `paper`  | The surface: halos, text on an `ink` fill                     | `#ffffff`                                                                       | `#11201b`                                                                       |
| `series` | Seafoam, indigo, orange, violet, amber, ocean, magenta, olive | `#009172` `#5366ce` `#d16022` `#8c54b2` `#b7810f` `#0e84b7` `#bf4a7f` `#60892c` | `#2eb090` `#7d92e8` `#e27641` `#b180d4` `#ca932e` `#4aa3d2` `#da709d` `#7da84c` |

Text tokens reach 4.5:1 on their theme's paper, series reach 3:1, and gridlines sit below the axis, which sits below the data. Assign series colors in order and fold a ninth series into "other". Adjacent series stay apart for readers with color-vision deficiencies, and the first three stay apart from each other in any pairing, which suits scatter plots and maps. The light series also reach 3:1 on the dark paper, so a raster drawn in them, such as a Lua `pixels` grid, reads in both themes.

## Code

`@mori/design/Code` draws code in mori's syntax colors with [Shiki](https://shiki.style), the TextMate-grammar highlighter. `CodeTokens` shows the code as plain text at once and in color once its answer arrives from a worker, which runs Shiki's core with its [JavaScript regex engine](https://shiki.style/guide/regex-engines#javascript-regexp-engine) and so needs no WebAssembly. The worker and the grammar of a language load the first time code of that language mounts, so a page without code downloads neither, and coloring never holds up the page. While someone types, the code around the edit keeps its colors until the answer for the new code is there. Where a page has no workers, and on a server, the highlighter runs in place.

```ts
import { CodeTokens, editorSize, languageOf } from "@mori/design/Code";

// In a view: highlighted code under a transparent textarea that edits it.
const language = languageOf(cell.engine, snapshot.path, code);

h.div.class("md-code").children(
  h.div.class("md-code-stack").children(
    CodeTokens(h, { key: cell.id, props: { code, language } }),
    h.textarea
      .class("md-code-input")
      .attrs({ ...editorSize(code), wrap: "off", spellcheck: "false" })
      .value(code)
      .on("input", ({ value }) => Message.UpdatedDraft({ code: value })),
  ),
);
```

`md-code-tokens` and `md-code-input` share every metric, so the textarea's caret and selection land on the glyphs the tokens draw. Keep both layers on those classes. `editorSize` sizes the textarea to its code where `field-sizing` isn't supported, and the `md-code` surface scrolls both layers together.

`languageOf` maps the [LSP language identifier](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocumentItem) a host declares for a cell, such as `sql` or `lua`, to the language mori colors, and any other identifier to plain text. Python colors the SQL in marimo's `mo.sql(f"""...""")` and the Markdown in `mo.md(r"""...""")` as SQL and Markdown. Malloy uses the TextMate grammar the Malloy project publishes in [`@malloydata/syntax-highlight`](https://www.npmjs.com/package/@malloydata/syntax-highlight) and colors the SQL in `duckdb.sql("""...""")` sources as SQL. The theme names each token's kind, and the `--code-*` custom properties in `style.css` color them: pine keywords, bark strings and numbers, and muted comments.

## Prose

`md-prose` sets rendered Markdown at a reading measure of 640 pixels, with pine headings, quiet links, and code in seafoam.

## StyleX and kit primitives

`@mori/design` exports compiled [StyleX](https://stylexjs.com/) tokens and `effect/ui/kit` surface primitives for Vite-bundled clients:

- `@mori/design/Tokens` holds the pure TypeScript light and dark palettes shared by `@mori/design/Chart`, `@mori/render/Frame`, and stylesheets.
- `@mori/design/tokens.stylex` exports typed StyleX variables (`colors`, `tones`, `shadows`) using CSS `light-dark(...)` alongside static constants (`fonts`, `space`, `text`, `radii`, `z`, `motion`).
- `@mori/design/sx` bridges `stylex.attrs(...)` onto `effect/ui/html` `Element` and `VoidElement` builders without overwriting existing classes or `effect/ui/kit` positioning inline styles.
- `@mori/design/Kit` provides StyleX-styled `kitStyles`, `SrOnly`, `DangerButton`, and `LinkButton`.

## Kit parts

`effect/ui/kit` components are headless, so draw their parts with these classes: `md-positioner` and `md-popup` for a `Select` or `Menu` popup, `md-option` for its items, `md-tooltip` for a `Tooltip` popup, `md-toasts` and `md-toast` for a `ToastProvider`, and `md-dialog-backdrop` and `md-dialog` for a `Dialog`. A popup's title that only a sheet needs has the class `md-sheet-title`. Popups animate through the kit's `data-starting-style` and `data-ending-style` attributes, and `prefers-reduced-motion` shortens every animation and transition to a millisecond.

A popup stays on screen for its exit after it closed, when its component may have forgotten what it was about. Draw its content through the `keeper` of `@mori/design/Popup`, which returns what the popup showed last until it has left, and nothing after that:

```ts
import * as Popup from "@mori/design/Popup";

const keep = Popup.keeper(h);

Menu(h, {
  // ...
  view: (menu) =>
    menu
      .popup(h.div.class("md-popup"))
      .children(
        ...keep("menu", menu, () => actions.map((action) => Item(h, menu, action))),
      ),
});
```

Provide `Popup.layer` beside the app, and a popup whose choice leads to another page finishes its exit over that page.

## Fingers and small windows

Under `(pointer: coarse)`, buttons, icon buttons and fields are 44 pixels high, and fields have 16 pixel text, the smallest that iOS doesn't zoom into. Give an element that has to look smaller the class `md-hit`, and it takes touches in 44 by 44 pixels around its center.

In a window that `compact` from `@mori/design/Compact` matches, `md-popup` and `md-dialog` become sheets at the bottom edge. Wrap the browser's router in `Sheets.layer`, and a sheet follows a finger that pulls it down, while the system's Back gesture closes it and keeps the page:

```ts
import * as Sheets from "@mori/design/Sheets";

const Main = BrowserHost.mount(App, props, root).pipe(
  Layer.provide(Sheets.layer(BrowserRouter.layer({ routes }))),
);
```

Both ways ask the component to close by sending **Escape** to the sheet, so a dialog that refuses to close while it submits stays open. Set `data-anchored` on the `md-positioner` of a popup that belongs beside its anchor, such as completions at a caret. Set `data-swipe-ignore` on content that a finger drags itself, such as a slider drawn from `div` elements.
