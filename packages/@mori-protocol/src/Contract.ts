/** The HTTP operations and stream records shared by mori hosts and clients.
 * @module
 */
import { features, makeHostContract } from "@marimo-team/host-protocol/experimental";
import { objects } from "@marimo-team/host-protocol/Objects";
import composite from "./features/composite.ts";
import values from "./features/values.ts";

const extensions = [...features, values, composite] as const;
const contract = makeHostContract(extensions);

/** The stream event schemas, including mori's experimental objects. */
export const events = contract.events;
/** Objects and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...extensions.flatMap((feature) => [...feature.objects]),
];
/** The versioned HTTP mount shared with marimo. */
export const basePath = "/api/marimo/v1";
/** The API with the paths a host serves. */
export const HostApi = contract.Api;
export const Api = HostApi.prefix(basePath);
