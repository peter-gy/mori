"""Run marimo's live conformance suite against a disposable mori host."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("sql", "compose", "js", "lua", "malloy"))
    engine = parser.parse_args().engine
    checkout = Path(os.environ["MARIMO_CHECKOUT"]).resolve()
    protocol = checkout / "protocols" / "host"
    cli = ["bun", "apps/@mori-cli/src/main.ts"]
    with tempfile.TemporaryDirectory(prefix="mori-conformance-") as directory:
        root = Path(directory)
        env = {**os.environ, "XDG_STATE_HOME": str(root / "state")}
        subprocess.run([*cli, "examples", str(root)], check=True, env=env)
        target = root / engine
        if engine == "sql":
            target = target / "ecommerce_analytics.duckdb"
        options = ["--python", str(checkout)] if engine == "compose" else []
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
            profile = []
            if engine in ("js", "lua", "sql", "malloy"):
                profile = ["-p", engine + "_workloads", "--require-operation", "runtime.execute"]
                env["PYTHONPATH"] = os.pathsep.join(filter(None, (
                    str(Path(__file__).resolve().parent), env.get("PYTHONPATH"),
                )))
            return subprocess.run([
                "uv", "run", "--locked", "--project", str(suite), "pytest",
                "-c", str(suite / "pyproject.toml"), str(suite), str(protocol / "experimental"),
                "--record", str(record), "--slow", *profile,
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
