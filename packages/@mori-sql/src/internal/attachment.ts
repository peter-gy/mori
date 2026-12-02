/** Verifies the file identity before creating a read-only attachment. @module */
import * as Fs from "node:fs/promises";
import type * as Files from "@mori/core/Files";

export interface Attachment {
  alias: string;
  path: string;
  identity: Files.Identity;
}

/** An attachment as the SQLite worker's JSON channel carries it. */
export interface EncodedAttachment {
  alias: string;
  path: string;
  identity: { dev: string; ino: string; birthtimeNs: string };
}

export const encodeAttachment = ({
  alias,
  path,
  identity,
}: Attachment): EncodedAttachment => ({
  alias,
  path,
  identity: {
    dev: String(identity.dev),
    ino: String(identity.ino),
    birthtimeNs: String(identity.birthtimeNs),
  },
});

export const decodeAttachment = ({
  alias,
  path,
  identity,
}: EncodedAttachment): Attachment => ({
  alias,
  path,
  identity: {
    dev: BigInt(identity.dev),
    ino: BigInt(identity.ino),
    birthtimeNs: BigInt(identity.birthtimeNs),
  },
});

export async function fileIdentity(path: string): Promise<Files.Identity> {
  const stat = await Fs.lstat(path, { bigint: true });
  if (!stat.isFile() || (await Fs.realpath(path)) !== path) {
    throw new Error("Expected the original project data file.");
  }
  return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
}

export const sameFile = (a: Files.Identity, b: Files.Identity) =>
  a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;

export async function attachmentPath(attachment: Attachment) {
  if (!sameFile(attachment.identity, await fileIdentity(attachment.path))) {
    throw new Error(
      "A project data file was replaced. Restart the SQL host to index the new file.",
    );
  }
  return attachment.path;
}
