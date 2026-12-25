/**
 * What a document's host lets a person do with it, which decides whether its menu shows.
 *
 * @module
 */
import type * as Host from "@mori/view/Host";
import { Schema } from "effect";

/** An action of a document's menu. */
export const Action = Schema.Literals([
  "new",
  "rename",
  "duplicate",
  "delete",
  "close",
]);
export type Action = typeof Action.Type;

/** A document, or a project's place for new ones, and what its host advertises. */
interface Offer {
  readonly projects: ReadonlyArray<Host.Project>;
  readonly operations: ReadonlyArray<string>;
  readonly notebook?:
    | (Pick<Host.Notebook, "project" | "operations"> & {
        readonly sourceVisible: boolean | null;
      })
    | undefined;
  readonly inWorkspace?: boolean | undefined;
}

/** The actions the host grants, in the order a menu lists them. */
export const offered = ({
  operations,
  notebook,
  projects,
  inWorkspace,
}: Offer): ReadonlyArray<Action> => {
  const allows = (operation: string) =>
    operations.includes(operation) && notebook?.operations.includes(operation);

  const actions: Array<Action> = [];

  if (projects.length > 0 && (inWorkspace || notebook === undefined)) {
    actions.push("new");
  }
  if (allows("notebook.update")) {
    actions.push("rename");
  }
  if (
    operations.includes("notebook.edit") &&
    notebook !== undefined &&
    notebook.sourceVisible !== false &&
    projects.some(({ id }) => id === notebook.project)
  ) {
    actions.push("duplicate");
  }
  if (inWorkspace) {
    actions.push("close");
  }
  if (allows("notebook.delete")) {
    actions.push("delete");
  }

  return actions;
};
