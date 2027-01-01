import type * as Config from "../../protocol/extensions/config.js";
import type * as Protocol from "../Protocol.js";
import { Problems } from "../Protocol.js";
/** The problem with a value a change sets, or null when it can be made. */
export declare function check({ set, }: Config.Change): Problems.InvalidRequestProblem | null;
/** The app config with the keys in `set` replaced and those in `remove` left out. */
export declare function apply(config: Readonly<Record<string, Protocol.Json>>, { set, remove }: Config.Change): Record<string, Protocol.Json>;
