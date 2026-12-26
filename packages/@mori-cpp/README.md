# @mori/cpp

Serve a directory of C++ documents to any marimo host client. The cells of a document form one C++23 program that compiles as you edit it, in about 50 milliseconds for a small notebook, and keeps the values of the cells you did not touch. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { implementation } from "@mori/cpp/host";

await FileHost.examples("notebooks", implementation.examples);
const app = Http.toWebHandler(implementation.host({ root: "notebooks" }), {
  token: "secret",
});
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `mori serve cpp notebooks`. `FileHost.examples` writes `savings.cpp`, which saves money under two sliders, and `julia.cpp`, which draws a fractal while you drag, into an empty directory.

## Notebook files

A document is a C++ file whose cells start at `// @cell` lines. A marker may name its cell and carry the cell's settings as JSON.

```cpp
// @cell monthly
auto monthly = slider("Each month", 0, 2000);

// @cell savings
double pot = 0;
vector<double> years;
for (int m = 1; m <= 360; m++) {
  pot = pot * 1.005 + monthly;
  if (m % 12 == 0) years.push_back(pot);
}
stat("After 30 years", "$" + group(pot));
plot(years, "Savings").xlabel("years");
```

Files are found, created, renamed, moved, saved, and deleted as in [@mori/js](../@mori-js/README.md#notebook-files).

## Cells

Declarations and statements stand side by side at the top level of a cell. Variables, functions, types, templates, concepts, and macros are shared with every other cell. The standard library is included and `using namespace std` is in effect, and a cell may add an `#include` of its own for a standard header.

The compiler tells which cell uses what, so the order on the page is free and an edit runs the cells that need it. Two cells that define the same name get an error, also when they overload a function.

A variable is read-only outside the cell that defines it. `total += 1` in another cell does not compile, because the result would depend on how often that cell ran. A cell that changes a variable of another through a function it calls gets a warning that names both.

A cell that does not compile stops itself and the cells that need it. The others run.

A cell can also hold a whole program. Its `main` runs as the last statement of the cell, and a return value other than zero fails the cell. The variables inside `main` stay there, so other cells read only what stands at the top level.

## What an edit keeps

A new build takes over the memory of the last one, so pointers, virtual objects, `std::function` values, and containers of the cells that did not run stay as they are. A cell that runs again first destroys what it made. Its destructors run, and its variables and `static` locals start over.

The memory is copied before each cell runs. When a cell throws, dereferences a null pointer, indexes past the end of a vector, calls `exit`, recurses without end, or is interrupted in an endless loop, the copy comes back and the other cells keep their values. The error names the line where the compiler knows it.

An index into a `vector`, a `string`, or a plain array is checked. `std::array`, `std::span`, and `std::deque` read past their end like in any other program, so use `at` there.

A program has 2 GiB of memory, one thread, no processes, no files, and no input. `std::thread` throws `std::system_error`, `system` does not compile, and `std::cin` is at its end. The variables of a notebook share 55 MiB, while the elements of a `vector` have the rest. Texts in the code keep their room when an edit replaces them, and once they fill it the runtime starts over and asks you to run the document again.

## While you type

A cell runs with every key that leaves the program whole. The compiler checks the code first, and the cell then runs with the values of the others kept aside. Code that does not compile, throws, never ends, or would stop another cell changes nothing, so the last good result stays until the code works again. The next key ends a cell that takes long, and one that nobody types in any more ends after ten seconds.

The document has the code once it works, and the web app saves it when typing rests. ⌘↵ runs the cell as it is, whether or not it works.

## Live values

`slider(label, min, max, start, step)` gives a `double`, `toggle(label, start)` a `bool`, and `input(label, start)` a `string`. Without a start, a slider stands in the middle. The arguments are literals, since a client shows the control before any cell runs. Moving a slider runs the cells that read it and compiles nothing. A slider without a step moves in even ones, and takes any value in between when a result asks for it.

## Outputs

The last expression of a cell is its output, with or without a semicolon. Assignments, streams, `printf` and its relatives, and `void` show nothing. A vector of structs opens in the document's table viewer with one column per member.

These functions add to the output in the order the cell calls them:

| Function                               | Shows                                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `stat(label, value)`                   | One result in large type                                                                                                                     |
| `plot(ys, name)`, `plot(xs, ys, name)` | A line chart. `.add(ys, name)` adds a series, `.bars()` and `.points()` change the marks, and `.xlabel`, `.ylabel`, and `.title` name things |
| `image(width, height, pixel)`          | A picture whose color at `(x, y)` the function `pixel` gives, as `rgb(r, g, b)` or `shade(t)` for a scale from 0 to 1                        |
| `md(text)`, `html(text)`, `svg(text)`  | Markdown, HTML, or a drawing                                                                                                                 |

`group(1004515)` writes `1,004,515`. `print`, `printf`, and `cout` write to the console.

## Find the input for a result

A number from `stat` and the points of a `plot` can be moved, and the slider that leads to them follows. Drag `$1,004,515`, or press it and type `1m`, and "Each month" goes to 995.505. The number is read out of the text, so `"$" + group(pot)`, `12.5%`, and `1.2M` all work, and a text with several numbers stays as it is.

The engine runs the cells between the slider and the result with other values, puts the memory back, and keeps nothing of it, not even what they printed. It looks near the present value first. Of the values that show the same rounded result, it takes the one with the fewest decimals, so `100.0` for twice a slider is 50 and not 49.98. When it finds no value that gives the result, the slider goes to the nearest one it found, and stays where it is when none is nearer. The page then says what is known: "The most Price can reach is 99.87" after it tried every step of a slider, and "Found nothing above $2,009,030" for a slider without a step, which has too many values to try them all.

A number you type is in the unit on screen, so `350` over `300 K` is 350 kelvin and `2.5` over `$1.2M` is 2.5 million. The search for it takes up to a second, and a step of a drag up to a quarter of one. A result has no answer when its cells read the clock or random numbers, give something else each time, or take longer than that for a single run. A slider reaches only the cells that C++ alone connects to it.

## Values in other engines

In a [composite document](../@mori-compose/README.md) a `%%cpp` cell reads what other engines define. A table arrives as a `vector` of structs with one member per column. Characters that C++ has no names for become `_`, so `unit price` is `unit_price`, and a column with missing values holds `optional`. Every number arrives as a `double`, because as a whole number `total / count` would drop its fraction.

```text
%%cpp
double total = 0;
for (auto& row : sales) total += row.units;
```

Numbers, texts, containers, and structs leave C++ as JSON, and a vector of structs as an Arrow table. Pointers, functions, streams, and classes with private members have no value elsewhere, so reading one from another engine fails with the reason.

## The compiler

The engine compiles with a changed version of [FTLC](https://github.com/rysana-os/ftlc), a C++ compiler by Rysana under the MIT license, built as one WebAssembly file that needs no C++ toolchain. The changes are the patches in [compiler](compiler), and `pixi run setup` builds the file from pinned sources. Building works on Apple silicon and on x64 and arm64 Linux.

It differs from GCC in some places. `std::sort` may leave equal elements in another order, seeded distributions give other numbers, `sizeof` of library types differs, and `std::wregex` is missing.

The mathematical functions are those of the JavaScript engine that runs the notebook, so the last digit of `sin` or `pow` can differ between Bun and Node.js.
