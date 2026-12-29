"""Run marimo's live conformance suite and mori's extension suites against a disposable mori host.

marimo's suite checks the host protocol and its experimental features. Each mori
extension keeps its own tests under `packages/@mori-protocol/extensions/<name>/
conformance`, which run against the same host with the programs `--mori-engine` picks.

The Hurl host's programs read a value from a JavaScript host this script serves beside
it, through the marimo host protocol, and a table and a long text from static files,
because the protocol sends a table as Arrow and other values as JSON.
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid


def wait_for_record(root, name, process):
    """The discovery record the host process named `name` published under `root`."""
    for _ in range(600):
        for path in root.glob("state/marimo/hosts-v1/*.json"):
            record = json.loads(path.read_text())
            if record["name"] == name:
                return path, record
        if process.poll() is not None:
            raise RuntimeError(f"{name} exited before publishing its record")
        time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for the discovery record of {name}")


def request(record, method, path, body=None, key=None):
    """Sends one host protocol request and answers its status and JSON body."""
    headers = {"Authorization": "Bearer " + record["token"], "Content-Type": "application/json"}
    if key is not None:
        headers["Idempotency-Key"] = key
    data = None if body is None else json.dumps(body).encode()
    sent = urllib.request.Request(record["url"] + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(sent, timeout=30) as response:
            return response.status, json.loads(response.read() or b"null")
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b"null")


def repeat(send, done):
    """Sends a request until its answer is `done`, the way a client without streams polls."""
    for _ in range(300):
        answer = send()
        if done(*answer):
            return answer
        time.sleep(0.1)
    raise RuntimeError(f"The host never answered as expected: {answer}")


def write_source(record):
    """Creates and runs the JavaScript notebook whose `price` the Hurl programs read."""
    status, notebook = request(
        record, "POST", "/notebooks", {"project_id": "js", "path": "workloads.js"}, uuid.uuid4().hex
    )
    assert status == 201, notebook
    path = "/notebooks/" + notebook["id"]
    cells = {"price": "const price = 17;"}
    status, edited = request(record, "POST", path + "/edits", {
        "changes": [{"kind": "create_cell", "cell": {"id": id, "code": code}} for id, code in cells.items()],
    }, uuid.uuid4().hex)
    assert status == 200, edited
    repeat(
        lambda: request(record, "PUT", path + "/runtime", {}, uuid.uuid4().hex),
        lambda status, runtime: status in (200, 202) and runtime["state"]["status"] == "ready",
    )
    key = uuid.uuid4().hex
    run = {"cells": [{"id": id} for id in cells]}
    repeat(
        lambda: request(record, "POST", path + "/runtime/runs", run, key),
        lambda status, run: status == 202 and run["state"]["status"] == "completed",
    )
    return notebook["id"]


def serve_files(directory):
    """Serves `directory` on a loopback port until the process exits, and answers its origin."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=directory))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}"


MOJO_SERVE = """
import * as NodePath from "node:path";
import { Effect } from "effect";
import { implementation } from "./src/host.ts";
import { untilSignal } from "../../apps/@mori-cli/src/Program.ts";
import { serveHost } from "../../apps/@mori-cli/src/Serve.ts";

const root = NodePath.resolve(process.argv[1]);
const host = implementation.host({ root });
await Effect.runPromise(
  untilSignal(
    "serve",
    Effect.gen(function* () {
      yield* serveHost({ host, port: 0, discovery: true, name: "mori-mojo" });
      return yield* Effect.never;
    }),
  ),
);
""".strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("sql", "compose", "js", "cpp", "lua", "malloy", "hurl", "r", "mojo"))
    engine = parser.parse_args().engine
    checkout = Path(os.environ["MARIMO_CHECKOUT"]).resolve()
    protocol = checkout / "protocols" / "host"
    cli = ["bun", "apps/@mori-cli/src/main.ts"]
    with tempfile.TemporaryDirectory(prefix="mori-conformance-") as directory:
        root = Path(directory)
        env = {**os.environ, "XDG_STATE_HOME": str(root / "state")}
        if engine == "mojo":
            target = root / "mojo"
            shutil.copytree(Path(__file__).resolve().parent.parent / "packages/@mori-mojo/examples", target)
        else:
            subprocess.run([*cli, "examples", str(root)], check=True, env=env)
            target = root / engine
        options = {"compose": ["--python", str(checkout)], "sql": ["--allow-import"]}.get(engine, [])
        processes = []
        try:
            if engine == "hurl":
                processes.append(subprocess.Popen([*cli, "serve", "js", str(root / "js"), "--port", "0"], env=env))
                _, js = wait_for_record(root, "mori-js", processes[-1])
                (root / "files").mkdir()
                (root / "files" / "rows.json").write_text('[{"a": 1, "b": "x"}, {"a": 2, "b": "y"}]')
                (root / "files" / "sparse.json").write_text(
                    '[{"a": 2, "b": "Two"}, {"a": null, "b": "None"}, {"a": 10, "b": "Ten"}]'
                )
                (root / "files" / "wide.json").write_text(
                    json.dumps([{"n": n, "text": "x" * 2**20} for n in range(6)])
                )
                (root / "files" / "long.txt").write_text("x" * 20000)
                env["js_token"] = js["token"]
                options = [
                    "--variable", "js_api=" + js["url"],
                    "--variable", "source=" + write_source(js),
                    "--variable", "files=" + serve_files(str(root / "files")),
                    "--secret", "js_token",
                ]
            if engine == "mojo":
                mojo_pkg = Path(__file__).resolve().parent.parent / "packages" / "@mori-mojo"
                processes.append(subprocess.Popen(["bun", "-e", MOJO_SERVE, str(target)], cwd=str(mojo_pkg), env=env))
            else:
                processes.append(subprocess.Popen([*cli, "serve", engine, str(target), "--port", "0", *options], env=env))
            record, _ = wait_for_record(root, "mori-" + engine, processes[-1])
            suite = protocol / "conformance"
            mori = Path(__file__).resolve().parent.parent / "packages" / "@mori-protocol"
            env["PYTHONPATH"] = os.pathsep.join(filter(None, (
                str(Path(__file__).resolve().parent), str(mori / "conformance"), env.get("PYTHONPATH"),
            )))
            profile = ["-p", "mori_fixtures", "--mori-engine", engine]
            if engine in ("js", "cpp", "lua", "sql", "malloy", "hurl", "r", "mojo"):
                profile += ["-p", engine + "_workloads", "--require-operation", "runtime.execute"]
            return subprocess.run([
                "uv", "run", "--locked", "--project", str(suite), "--with", "pyarrow==22.0.0",
                "python", "-m", "pytest",
                "-c", str(suite / "pyproject.toml"), str(suite), str(protocol / "experimental"),
                str(mori / "extensions"), "--record", str(record), "--slow", *profile,
            ], env=env, timeout=300).returncode
        finally:
            for host in reversed(processes):
                host.terminate()
                try:
                    host.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    host.kill()
                    host.wait()


if __name__ == "__main__":
    raise SystemExit(main())
