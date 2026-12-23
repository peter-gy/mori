/**
 * What an operator reads of a composite at work: a span for each call it makes on an
 * engine's child notebook and each wait on a linked source, under the run they serve.
 */
import { expect, it } from "vite-plus/test";
import type { Tracer } from "effect";
import { Option } from "effect";
import * as Observed from "@mori/core/testing/Observed";
import { document, open } from "./host.ts";

/** The spans around `span`, outermost first. */
const path = (span: Tracer.Span | undefined): ReadonlyArray<Tracer.Span> => {
  const parent = span && Option.getOrUndefined(span.parent);

  return [
    ...(parent?._tag === "Span" ? path(parent) : []),
    ...(span === undefined ? [] : [span]),
  ];
};

it("traces a run into its engines' notebooks and through its links", async () => {
  const observed = Observed.make();
  const compose = await open(
    {
      "source.mori": document({ rate: "%%js\nconst hidden_rate = 2;" }),
      "reader.mori": document({
        link: "%%link ./source.mori\nlocal_rate = hidden_rate",
        total: "%%js\nconst total = local_rate * 10;",
      }),
    },
    { observers: observed.context },
  );
  try {
    const reader = await compose.notebook("reader.mori");
    await reader.start();
    expect(await reader.run("link", "total")).toMatchObject({
      state: { outcome: { kind: "succeeded" } },
    });
    const source = await compose.notebook("source.mori");
    const of = (name: string) =>
      observed
        .named(name)
        .filter((span) => span.attributes.get("notebook_id") === reader.id);

    const [linked] = of("Link.run");
    expect(linked?.attributes.get("cell_id")).toBe("link");
    // The source had not run, so the link waited for it before it read the name.
    for (const name of ["Source.wait", "Source.read"]) {
      const [wait] = of(name);
      expect(wait?.attributes.get("source_id")).toBe(source.id);
      expect(path(wait)).toContain(linked);
    }

    const [ran] = of("Child.run");
    expect(ran?.attributes.get("engine")).toBe("js");
    expect(path(ran).map((span) => span.name)).toEqual(
      expect.arrayContaining(["runtime.run", "Backend.runCells", "Child.run"]),
    );
    // The child's own host and engine work under the composite's request.
    const child = ran?.attributes.get("child_id");
    const inner = observed
      .named("Backend.runCells")
      .find((span) => span.attributes.get("notebook_id") === child);
    expect(path(inner)).toContain(ran);
    expect(inner?.attributes.get("request_id")).toBe(
      path(ran)
        .find((span) => span.name === "runtime.run")
        ?.attributes.get("request_id"),
    );
    expect(of("Child.completed")[0]?.attributes.get("run_id")).toEqual(
      inner?.attributes.get("run_id"),
    );

    for (const hidden of ["hidden_rate = 2", "local_rate * 10"]) {
      expect(observed.text()).not.toContain(hidden);
    }
  } finally {
    await compose.close();
  }
}, 30_000);
