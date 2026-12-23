/** Reads a value through its public HTTP route and decodes Arrow IPC for host tests. @module */
import * as Arrow from "apache-arrow";
import type * as Protocol from "../src/Protocol.ts";

/** Calls the revision-addressed route using a host's published revision. */
export function read(
  url: string,
  token: string,
  id: string,
  variable: Pick<Protocol.Variable, "name" | "revision">,
  accept = "*/*",
) {
  const target = new URL(
    url + "/extensions/mori.value/notebooks/" + encodeURIComponent(id) + "/value",
  );
  target.search = new URLSearchParams({
    name: variable.name,
    execution_id: variable.revision.execution_id,
    update: String(variable.revision.update),
  }).toString();
  return fetch(target, { headers: { authorization: "Bearer " + token, accept } });
}

/** Decodes an Arrow stream for assertions on the wire data. */
export async function table<T extends Arrow.TypeMap = Arrow.TypeMap>(
  response: Response,
) {
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return Arrow.tableFromIPC<T>(new Uint8Array(await response.arrayBuffer()));
}
