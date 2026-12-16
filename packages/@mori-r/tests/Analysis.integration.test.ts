/**
 * The host's analysis of free names agrees with `codetools::findGlobals`, the analysis
 * R's own `R CMD check` uses, on idioms that trip up a reader of R and on every cell of
 * the example documents. A variable read must match codetools' `variables`, and a
 * name read only in call position must match its `functions`, which are what a cell
 * passes to `refs` and resolves only to cells that may define a function.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as CellFile from "@mori/core/CellFile";
import * as Analysis from "../src/Analysis.ts";
import * as R from "../src/R.ts";

/** Free names as codetools reports them for code run as a function body. */
const Globals = Schema.Struct({
  variables: Schema.Array(Schema.String),
  functions: Schema.Array(Schema.String),
});

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Globals)));

const program = `
cells <- jsonlite::fromJSON(file("stdin"))
out <- lapply(cells, function(code) {
  fn <- eval(parse(text = paste0("function() {\\n", code, "\\n}"))[[1]])
  g <- codetools::findGlobals(fn, merge = FALSE)
  list(variables = I(g$variables), functions = I(g$functions))
})
cat(jsonlite::toJSON(out, auto_unbox = TRUE))
`;

function findGlobals(cells: ReadonlyArray<string>) {
  const binary = R.find();

  if (binary === undefined) {
    throw new Error(`Rscript not found. ${R.installHint}`);
  }

  return decode(
    NodeChildProcess.execFileSync(binary, ["--vanilla", "-e", program], {
      input: JSON.stringify(cells),
      encoding: "utf8",
    }),
  );
}

/** Calls codetools lists that are R's syntax rather than names a cell could define. */
const syntax = /^(?:[^A-Za-z.]|for$|if$|while$|repeat$|break$|next$|function$|return$)/;

/** What the host reads from `code`, next to what codetools reads from it. */
function compare(cells: ReadonlyArray<string>) {
  const oracle = findGlobals(cells);

  return cells.map((code, index) => {
    const parsed = Analysis.parseCell(code);
    const globals = oracle[index] ?? { variables: [], functions: [] };

    return {
      code,
      host: { reads: parsed.reads.toSorted(), calls: parsed.calls.toSorted() },
      // R sorts by the locale's collation, so both sides sort here.
      codetools: {
        reads: globals.variables.toSorted(),
        calls: globals.functions
          .filter((name) => !syntax.test(name) && !globals.variables.includes(name))
          .toSorted(),
      },
    };
  });
}

describe("R analysis against codetools", () => {
  it("reads the same variables and calls as findGlobals", () => {
    const cells = [
      "x <- c(1, 2)\nmean(x)",
      ".df <- data.frame(a = 1)\n.df$c",
      "df$c + 1",
      "obj@slot",
      "x$y$z",
      "f <- function(a, b = a + k) a + b\nf(1)",
      "lapply(xs, function(x) x * scale)",
      String.raw`\(x) x + offset`,
      "local({ a <- 1; a + b })",
      "for (i in seq_len(n)) total <- total + i",
      "x <- x + 1",
      "fit <- lm(mpg ~ wt + hp, data = cars)",
      "~ x + y",
      "quote(a + b)",
      "expression(a + b)",
      "y <- substitute(a + b)",
      "bquote(.(a) + b)",
      "library(ggplot2)\nrequire(dplyr)",
      "base::c(1)",
      "c <- 3\nc(c, 1)",
      "dplyr::filter(df, mpg > threshold)",
      "cars |> dplyr::mutate(kpl = mpg * 0.425)",
      "summarise(df, n = n(), avg = mean(x))",
      "do.call(fun, args)",
      "switch(kind, a = 1, b = alt)",
      "tryCatch(risky(), error = function(e) fallback)",
      "if (flag) a else b",
      "while (go) go <- FALSE",
      "a -> b",
      "x = y <- 1",
      "f(x)(y)",
      "`my var` + 1",
    ];

    for (const { code, host, codetools } of compare(cells)) {
      expect({ code, ...host }).toEqual({ code, ...codetools });
    }
  });

  it("reads the example documents' cells as findGlobals does", async () => {
    const examples = new URL("../examples/", import.meta.url);
    const files = await NodeFs.readdir(examples);
    const cells = (
      await Promise.all(
        files.map(async (name) =>
          CellFile.make("#")
            .decode(
              await NodeFs.readFile(NodePath.join(examples.pathname, name), "utf8"),
            )
            .cells.map((cell) => cell.code),
        ),
      )
    )
      .flat()
      .filter((code) => Analysis.parseCell(code).form === null);

    expect(cells).not.toEqual([]);
    for (const { code, host, codetools } of compare(cells)) {
      expect({ code, ...host }).toEqual({ code, ...codetools });
    }
  });

  it("reads the target of a replacement assignment, which codetools takes for a local", () => {
    // `names(x) <- value` calls `names<-` on the current `x`, so the cell needs the
    // value another cell bound. Inside a function, codetools sees a local copy.
    const [replaced] = compare(['names(x) <- c("a")']);

    expect(replaced?.host.reads).toEqual(["x"]);
    expect(replaced?.codetools.reads).toEqual([]);
  });
});
