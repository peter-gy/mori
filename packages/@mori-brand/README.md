# @mori/brand

mori's logo, drawn as [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui) view functions for the web app and as SVG files for everything else.

```ts
import * as Brand from "@mori/brand";

// In a view:
h.a.attr("href", "/").children(Brand.Lockup(h, { size: 22, label: "mori" }));
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/stacked-dark.svg">
    <img src="assets/stacked.svg" width="132" alt="The mori logo: a ring of tree tips pointing at an open circle, over the name">
  </picture>
</p>

The mark is called the clearing. It is the view straight up from a forest floor, where trees lean in from every side and their tips stop at one circle. The moon is the space they leave open. The name is set in [Italiana](https://fontsource.org/fonts/italiana) and drawn as an outline, so a page loads no font for it.

## Components

| Function              | Draws                            | Use it                                                    |
| --------------------- | -------------------------------- | --------------------------------------------------------- |
| `Lockup(h, options)`  | The mark with the name beside it | Where someone arrives, such as the launcher               |
| `Mark(h, options)`    | The mark alone                   | Where the name is known, such as a document's header      |
| `Stacked(h, options)` | The mark with the name under it  | On a page that opens with the logo, such as a title slide |

`size` is the width of the mark in pixels, 20 by default, and the name scales with it. `label` is what a screen reader says. Leave it out inside a link that has a name of its own, and the logo is hidden from screen readers.

The components draw in the current text color, so the logo follows the light or dark theme of the text around it. They also pick the drawing for the size. The mark has 30 trees above 60 pixels, 18 above 28, and 11 at toolbar and tab sizes, and small letters get heavier strokes, because the thinnest lines of the name would otherwise fall between pixels.

## Files

[`assets`](assets/) holds the logo for pages that cannot run the components. Files that end in `-dark` are for a dark ground.

| File                              | Contents                                                     |
| --------------------------------- | ------------------------------------------------------------ |
| `lockup.svg`, `lockup-dark.svg`   | The mark with the name beside it                             |
| `stacked.svg`, `stacked-dark.svg` | The mark with the name under it                              |
| `mark.svg`, `mark-dark.svg`       | The mark alone                                               |
| `app-icon.svg`                    | The mark on a rounded dark square                            |
| `app-icon-maskable.svg`           | The mark on a dark square that Android may cut to a shape    |
| `app-icon-*.png`                  | Both app icons as pictures for a home screen                 |
| `apple-touch-icon.png`            | The square icon at the size iOS asks for                     |
| `favicon.svg`                     | The mark for a browser tab, which follows the system's theme |

They are generated. After a change to the drawings, write them again and commit the result:

```sh
cd packages/@mori-brand
pixi run bun run assets
```

`palette` from `@mori/brand/Files` holds their colors.

| Color         | Value     | Use                        |
| ------------- | --------- | -------------------------- |
| `nightPine`   | `#0f2a23` | The logo on a light ground |
| `moonlight`   | `#e3e9db` | The logo on a dark ground  |
| `forestFloor` | `#0b1f1a` | The ground of the app icon |

Keep the logo in one color, and leave at least a quarter of the mark's width free around it.
