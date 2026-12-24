/**
 * Names the place a process id means something in: this machine and, on Linux, the
 * process namespace, which a container has of its own.
 *
 * Two hosts can share a state directory without sharing processes, as a container with a
 * mounted home folder does, or two machines with a home folder on the network.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";

/** What the system says, or nothing where it does not say it, as on macOS. */
const said = (read: () => Promise<string>) => read().catch(() => "");

/** The place this process runs in, as 16 hexadecimal digits. */
export const here = async (): Promise<string> => {
  const parts = [
    NodeOs.hostname(),
    await said(() => NodeFs.readFile("/etc/machine-id", "utf8")),
    await said(() => NodeFs.readlink("/proc/self/ns/pid")),
  ];

  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 16);
};

/** The name of a record's file, which says where the process that wrote it runs. */
export const fileName = (origin: string) => `${crypto.randomUUID()}.${origin}.json`;

/** The place in a record's file name, or undefined for a record mori did not write. */
export const inName = (name: string) => /\.([0-9a-f]{16})\.json$/.exec(name)?.[1];
