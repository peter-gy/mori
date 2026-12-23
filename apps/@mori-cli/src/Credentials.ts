/**
 * The secrets `mori` reads from private files, and the one it keeps.
 *
 * A credential file is a regular file that the user owns, with no permissions for
 * anyone else, holding one nonempty line. {@link read} takes one that a flag names.
 * {@link mcp} keeps the token of `mori mcp --http` in one, because an MCP client's
 * configuration holds the token and has to work after the server restarts.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { stateDir } from "@mori/core/Discovery";
import { Predicate } from "effect";
import { UsageError } from "./Connect.ts";

type Flag = "token-file" | "key-file" | "mcp-token-file";

/** Reads the credential file at `path`, which `--<flag>` names. */
async function open(path: string, flag: Flag): Promise<string> {
  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFs.constants;
    const file = await NodeFs.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0
      ) {
        throw new UsageError(
          `--${flag} requires a regular file you own with no group or other permissions. Use chmod 600 on ${path}.`,
        );
      }

      const secret = (await file.readFile("utf8")).trim();
      if (secret === "" || /[\r\n]/.test(secret)) {
        throw new UsageError(`--${flag} requires a file containing one nonempty line.`);
      }
      return secret;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    throw new UsageError(
      `Could not open the credential file for --${flag}. Use a private regular file at ${path}.`,
    );
  }
}

/** The secret in the file `--<flag>` names, or undefined without the flag. */
export const read = async (path: string | undefined, flag: Flag) =>
  path === undefined ? undefined : open(path, flag);

const code = (error: unknown) =>
  Predicate.hasProperty(error, "code") ? error.code : undefined;

/**
 * Writes a new secret to `path` unless a file is there. The file appears whole, so of
 * two servers that start at once, both read the secret of the first.
 */
async function create(path: string) {
  const staged = `${path}.${NodeCrypto.randomBytes(8).toString("hex")}.tmp`;
  await NodeFs.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });

  try {
    await NodeFs.writeFile(
      staged,
      `${NodeCrypto.randomBytes(32).toString("base64url")}\n`,
      { flag: "wx", mode: 0o600 },
    );
    await NodeFs.link(staged, path);
  } catch (error) {
    if (code(error) !== "EEXIST") {
      throw error;
    }
  } finally {
    await NodeFs.rm(staged, { force: true });
  }
}

/**
 * The token `mori mcp --http` takes from its clients, and the file that holds it.
 *
 * Without `path`, the file is `mori/mcp-token` in the user's state directory, created
 * with a random token on first use. Delete it to give out a new one.
 */
export async function mcp(path: string | undefined) {
  const kept = path ?? NodePath.join(NodePath.dirname(stateDir()), "mori", "mcp-token");

  if (path === undefined) {
    await create(kept);
  }
  return { path: kept, token: await open(kept, "mcp-token-file") };
}

/** `path` as one word of a POSIX shell command. */
export const quoted = (path: string) => `'${path.replaceAll("'", String.raw`'\''`)}'`;
