"""Run marimo's live conformance suite and mori's feature suites against a disposable mori host.

marimo's suite checks the host protocol and its experimental features. Each mori
protocol feature keeps its own tests under `packages/@mori-protocol/features/<feature>/
conformance`, which run against the same host with the programs `--mori-engine` picks.
"""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("sql", "compose", "js", "lua", "malloy", "hurl"))
    engine = parser.parse_args().engine
    checkout = Path(os.environ["MARIMO_CHECKOUT"]).resolve()
    protocol = checkout / "protocols" / "host"
    cli = ["bun", "apps/@mori-cli/src/main.ts"]
    with tempfile.TemporaryDirectory(prefix="mori-conformance-") as directory:
        root = Path(directory)
        env = {**os.environ, "XDG_STATE_HOME": str(root / "state")}
        subprocess.run([*cli, "examples", str(root)], check=True, env=env)
        target = root / engine
        options = (
            ["--python", str(checkout)] if engine == "compose"
            else ["--example-api"] if engine == "hurl"
            else []
        )
        host = subprocess.Popen([*cli, "serve", engine, str(target), "--port", "0", *options], env=env)
        try:
            for _ in range(600):
                record = next(root.glob("state/marimo/hosts-v1/*.json"), None)
                if record:
                    break
                if host.poll() is not None:
                    raise RuntimeError("Host exited before publishing its record")
                time.sleep(0.1)
            else:
                raise RuntimeError("Timed out waiting for the discovery record")
            suite = protocol / "conformance"
            mori = Path(__file__).resolve().parent.parent / "packages" / "@mori-protocol"
            env["PYTHONPATH"] = os.pathsep.join(filter(None, (
                str(Path(__file__).resolve().parent), str(mori / "conformance"), env.get("PYTHONPATH"),
            )))
            profile = ["-p", "mori_fixtures", "--mori-engine", engine]
            if engine in ("js", "lua", "sql", "malloy", "hurl"):
                profile += ["-p", engine + "_workloads", "--require-operation", "runtime.execute"]
            return subprocess.run([
                "uv", "run", "--locked", "--project", str(suite), "--with", "pyarrow==22.0.0",
                "python", "-m", "pytest",
                "-c", str(suite / "pyproject.toml"), str(suite), str(protocol / "experimental"),
                str(mori / "features"), "--record", str(record), "--slow", *profile,
            ], env=env, timeout=300).returncode
        finally:
            host.terminate()
            try:
                host.wait(timeout=20)
            except subprocess.TimeoutExpired:
                host.kill()
                host.wait()


if __name__ == "__main__":
    raise SystemExit(main())
