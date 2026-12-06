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
 * survive the next call. `protocol.hurl` takes a document on a JavaScript host through
 * its life over the marimo host protocol, reading the host's API as `{{js_api}}` and
 * its token as the secret `{{js_token}}`. `github.hurl` reads marimo's repository,
 * releases, and contributors from GitHub's REST API at `{{github}}`, sending
 * `{{github_auth}}` as its `Authorization` header, and revalidates with an `ETag`.
 * `failures.hurl` shows how requests fail against both. A host serving them provides
 * these names.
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
