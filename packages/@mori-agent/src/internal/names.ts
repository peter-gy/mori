/**
 * The ids an agent names hosts by, over the looks of one process.
 *
 * Several hosts can run under one name, and they come and go between two calls. An id
 * that passed from one to another beside it would send a call to the wrong notebook, so a
 * host keeps its id while it runs, and hosts that share a name are told apart by port.
 *
 * This module has no imports, so `specs/HostIds.tla.ts` checks it as it ships.
 *
 * @module
 */

/** A running host: the name it published, its URL, and the URL's port. */
export interface Running {
  readonly name: string;
  readonly url: string;
  readonly port: string;
}

/** The id that names a host whatever else runs, which every process gives it. */
export const addressed = ({ name, port }: Omit<Running, "url">) => `${name}-${port}`;

/**
 * An id for each of `found`, in their order. `given` holds the ids of the last look by
 * URL. A new host takes its plain name only when no other host runs under it.
 */
export const assign = (
  found: ReadonlyArray<Running>,
  given: ReadonlyMap<string, string>,
): ReadonlyArray<string> => {
  const kept = found.map((host) => {
    const id = given.get(host.url);
    // Another program can take over a port, and then it is another host.
    return id === host.name || id === addressed(host) ? id : undefined;
  });
  return found.map(
    (host, index) =>
      kept[index] ??
      (found.filter(({ name }) => name === host.name).length === 1
        ? host.name
        : addressed(host)),
  );
};

/**
 * Whether a host works on other projects than the one an agent met under the same id.
 * `met` and `now` are the project directories. A host without any says nothing, and one
 * that has a project in common is the same one, which started again.
 */
export const isStranger = (
  met: ReadonlyArray<string>,
  now: ReadonlyArray<string>,
): boolean =>
  met.length > 0 && now.length > 0 && !met.some((root) => now.includes(root));
