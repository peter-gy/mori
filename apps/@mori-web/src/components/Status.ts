/**
 * How the web app's pages name runtimes, documents and attached clients.
 *
 * @module
 */
import type { IconName, Tone } from "@mori/design";
import { Dot, Icon } from "@mori/design";
import { SrOnly } from "@mori/design/Kit";
import type { Html } from "effect/ui/html";
import type * as Snapshot from "@mori/view/Snapshot";

/** A runtime's state as people say it. */
export function runtimeText(runtime: Snapshot.Runtime | null): string {
  if (runtime === null) {
    return "No runtime";
  }

  switch (runtime.status) {
    case "starting":
      return "Starting";
    case "ready":
      return "Ready";
    case "stopping":
      return "Stopping";
    case "ended":
      return runtime.failed ? "Failed" : "Stopped";
  }
}

/** The dot tone for a runtime: ready is live work, starting is queued. */
export function runtimeTone(runtime: Snapshot.Runtime | null) {
  if (runtime === null) {
    return "unexecuted" as const;
  }

  switch (runtime.status) {
    case "starting":
    case "stopping":
      return "queued" as const;
    case "ready":
      return "running" as const;
    case "ended":
      return runtime.failed ? ("failed" as const) : ("unexecuted" as const);
  }
}

/**
 * What a compact header says under the document's name: the one thing that matters
 * most, trouble first.
 */
export const compactState = ({
  away,
  snapshot,
  ended,
  saving,
  savable,
  running,
  sending,
}: {
  readonly away: boolean;
  readonly snapshot: Snapshot.Snapshot;
  readonly ended: string | null;
  readonly saving: boolean;
  readonly savable: boolean;
  readonly running: number;
  readonly sending: boolean;
}): readonly [tone: Tone, text: string] => {
  if (ended !== null) {
    return ["failed", ended];
  }
  if (snapshot.phase !== "live") {
    return away
      ? ["outdated", "Host stopped"]
      : [
          "queued",
          snapshot.phase === "snapshot"
            ? "Connecting…"
            : snapshot.connection === "connected"
              ? "Catching up…"
              : "Reconnecting…",
        ];
  }
  if (saving) {
    return ["queued", "Saving…"];
  }
  if (savable && snapshot.document?.saved === false) {
    return ["outdated", "Unsaved changes"];
  }
  if (running > 0) {
    return ["running", `Running ${running}`];
  }
  if (sending) {
    return ["queued", "Sending…"];
  }
  const outdated = snapshot.cells.filter((cell) => cell.status === "outdated").length;
  return outdated > 0
    ? ["outdated", `${outdated} outdated`]
    : [runtimeTone(snapshot.runtime), runtimeText(snapshot.runtime)];
};

/** The icon for an attached client's kind. */
function attachmentIcon(kind: string): IconName {
  switch (kind) {
    case "browser":
      return "browser";
    case "cli":
      return "terminal";
    case "agent":
      return "agent";
    default:
      return "plug";
  }
}

/**
 * One avatar per attached client: its kind's icon, named in its title and for
 * assistive technology, this page ringed in ink.
 *
 * Streams that share an identity belong to one client, such as a page that reloaded
 * while its previous stream was closing, so they show as one avatar.
 */
export const Presence = <M>(
  h: Html.H<M>,
  attachments: ReadonlyArray<Snapshot.Attachment>,
  self: string | null,
) =>
  h.ul
    .class("presence")
    .attr("aria-label", "Attached clients")
    .children(
      [
        ...new Map(
          attachments.map((attachment) => [
            attachment.identity ?? attachment.id,
            attachment,
          ]),
        ).values(),
      ].map((attachment) => {
        const mine = self !== null && attachment.identity === self;

        return h.li
          .key(attachment.id)
          .class("presence-chip")
          .attrs({
            "data-kind": attachment.kind,
            "data-self": mine ? "" : undefined,
            title: `${attachment.kind}${attachment.name === null ? "" : ` · ${attachment.name}`}${mine ? " · this tab" : ""}`,
          })
          .children(
            Icon(h, attachmentIcon(attachment.kind), 13),
            SrOnly(h).children(mine ? "you" : (attachment.name ?? attachment.kind)),
          );
      }),
    );

/** A dot and a word for a runtime. */
export const RuntimeBadge = <M>(h: Html.H<M>, runtime: Snapshot.Runtime | null) =>
  h.span
    .class("runtime-badge")
    .children(Dot(h, runtimeTone(runtime)), runtimeText(runtime));
