/**
 * Toasts the web app posts when an operation fails or needs a word.
 *
 * @module
 */
import type { ToastData } from "@effect/ui-kit";
import type { OperationFailed } from "@mori/view/Notebook";

/** A request to the `ToastProvider` above the page to show a toast. */
export const notice = (toast: ToastData) => ({ _tag: "RequestedAdd" as const, toast });

/** What a stale precondition means for an operation that names one. */
function stale(operation: string): string | undefined {
  switch (operation) {
    case "notebook.edit":
      return "Another client edited this cell first. Your draft is kept, so run it again to replace theirs.";
    case "notebook.save":
      return "The notebook changed before it was saved. Save again to store it as it is now.";
    case "runtime.run":
      return "The cell changed before it ran. Run it again to run it as it is now.";
    default:
      return undefined;
  }
}

/** The toast for an operation the host refused or could not receive. */
export const failure = (error: OperationFailed): ToastData => ({
  id: `${error.operation}:${error.title}`,
  title: error.status === 412 ? "Changed elsewhere" : error.title,
  description:
    (error.status === 412 ? stale(error.operation) : undefined) ??
    error.detail ??
    `The host answered ${error.operation} with ${error.status}.`,
  type: "error",
});
