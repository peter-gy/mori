/**
 * Writes the example Hurl notebooks that `mori demo` serves.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";

const examples = new URL("../examples/", import.meta.url);

/**
 * Writes the example notebooks into `directory`, creating it when it is missing, and
 * answers the directory.
 *
 * A directory that already has files is left as it is, so edits made in the browser
 * survive the next call. The notebooks read the example API's base URL as `{{api}}`
 * and its password as the secret `{{api_password}}`, which a host serving them
 * provides. `shop.hurl` signs in and manages an order, `graphql.hurl` queries and
 * reviews over GraphQL, `pages.hurl` walks a paginated list, `cache.hurl` revalidates
 * with validators, and `failures.hurl` shows how requests fail.
 */
export async function writeExamples(directory: string): Promise<string> {
  await NodeFs.mkdir(directory, { recursive: true });

  if ((await NodeFs.readdir(directory)).length === 0) {
    for (const name of await NodeFs.readdir(examples)) {
      await NodeFs.copyFile(new URL(name, examples), NodePath.join(directory, name));
    }
  }

  return directory;
}
