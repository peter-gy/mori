import { Dialog, DialogEvents, FileDrop, FileDropEvents } from "effect/ui/kit";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import type * as Host from "@mori/view/Host";
import * as Manage from "@mori/view/Manage";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { DataImport } from "../src/components/DataImport.ts";

const project: Host.Project = {
  id: "p",
  name: "Sales",
  root: null,
  status: "indexed",
  operations: ["mori.sql.import"],
};
const name = "a-year-of-trips-with-a-name-that-does-not-fit-the-field.csv";
const file = new File(["a,b\n1,2\n"], name);

it.effect("shows the whole name of the file, and refuses one before it is sent", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(DataImport, {
      host: "sql",
      projects: [project],
    });
    scene
      .childEmit(Dialog, DialogEvents.RequestedOpen({ triggerId: null }))
      .loaded("formats", {
        formats: [{ extension: ".csv", label: "CSV" }],
        max_bytes: 16 * 1024 ** 2,
      })
      .childEmit(
        FileDrop,
        FileDropEvents.Rejected({ files: [file], reason: "file-too-large" }),
      )
      .expect(HtmlLocator.role("alert"))
      .toHaveText(`${name} is larger than this project imports.`)
      .childEmit(FileDrop, FileDropEvents.Picked({ files: [file] }))
      .expect(HtmlLocator.role("alert"))
      .toBeAbsent()
      .expect(Locator.text(name))
      .toExist()
      .submit(Locator.tag("form"));
    scene
      .expect(HtmlLocator.role("status"))
      .toHaveText(`Sending ${name}, 1 KiB, to the host…`)
      .fail(Manage.ImportFile, new Gateway.Rejected({ message: "Line 2 has no end." }))
      .expect(HtmlLocator.role("alert"))
      .toHaveText("Line 2 has no end.");
  }),
);
