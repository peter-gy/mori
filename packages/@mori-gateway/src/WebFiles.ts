/**
 * Serves the files of a built web client.
 *
 * The build compresses its files once, as `app.js.br` and `app.js.gz` beside `app.js`,
 * and a request gets the one it accepts, so no request waits for compression. A file
 * without a compressed copy is sent as it is.
 *
 * The files below `assets/` have their content's hash in their names and never change.
 * The page itself is asked for again on every visit, and its entity tag turns that into
 * an empty `304` until the next build.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import type * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as Encoding from "./Encoding.ts";
import * as EntityTag from "./EntityTag.ts";

const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".json", "application/json"],
  [".txt", "text/plain; charset=utf-8"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
]);

/** The files the build compresses. Fonts and pictures are compressed as they are. */
const text = new Set([".html", ".js", ".css", ".svg", ".json", ".txt"]);

/** The suffix the build gives a file's copy in each encoding. */
const suffixes: Record<Encoding.Encoding, string> = { br: ".br", gzip: ".gz" };

const isInside = (root: string, path: string) => {
  const inside = NodePath.relative(root, path);

  return (
    inside !== ".." &&
    !inside.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(inside)
  );
};

/**
 * Answers a request for `pathname` from the build in `root`, or resolves to false when
 * the build has no such file.
 *
 * Any path outside `assets/` that names no file is a page of the app, even one that
 * looks like a file name, such as `/h/js/n/pricing.js`.
 */
export async function serve(
  root: string,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  pathname: string,
): Promise<boolean> {
  const file = NodePath.join(root, pathname === "/" ? "index.html" : pathname);

  if (!isInside(root, file)) {
    return false;
  }

  // Containment is checked again on real paths, so a symbolic link in the build
  // can't serve a file from outside it.
  const realRoot = await NodeFs.realpath(root).catch(() => undefined);
  const read = async (path: string) => {
    const real = await NodeFs.realpath(path).catch(() => undefined);

    return realRoot === undefined || real === undefined || !isInside(realRoot, real)
      ? undefined
      : NodeFs.readFile(real).catch(() => undefined);
  };

  const accepted = Encoding.preferred(request.headers["accept-encoding"]);
  const find = async (path: string) => {
    const varies = text.has(NodePath.extname(path));
    const copy =
      varies && accepted !== undefined
        ? await read(path + suffixes[accepted])
        : undefined;
    const body = copy ?? (await read(path));

    return body === undefined
      ? undefined
      : { path, body, varies, encoding: copy === undefined ? undefined : accepted };
  };

  const asset = NodePath.relative(root, file).split(NodePath.sep)[0] === "assets";
  const found =
    (await find(file)) ??
    (asset ? undefined : await find(NodePath.join(root, "index.html")));

  if (found === undefined) {
    return false;
  }

  const { path, body, varies, encoding } = found;
  const extension = NodePath.extname(path);
  const etag = EntityTag.of(body);

  if (varies) {
    response.setHeader("vary", "Accept-Encoding");
  }
  response.setHeader("etag", etag);
  response.setHeader(
    "cache-control",
    asset ? "public, max-age=31536000, immutable" : "no-cache",
  );
  // Only the app's own documents may register WebMCP tools. Frames that show cell
  // output have opaque origins, so the policy keeps them out.
  if (extension === ".html") {
    response.setHeader("permissions-policy", "tools=(self)");
  }

  if (EntityTag.matches(request.headers["if-none-match"], etag)) {
    response.writeHead(304).end();
    return true;
  }
  if (encoding !== undefined) {
    response.setHeader("content-encoding", encoding);
  }
  response
    .writeHead(200, {
      "content-type": types.get(extension) ?? "application/octet-stream",
      "content-length": body.length,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    })
    .end(request.method === "HEAD" ? undefined : body);

  return true;
}
