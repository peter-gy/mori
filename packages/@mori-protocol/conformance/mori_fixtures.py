"""Check mori's host extensions on a running host through its HTTP and SSE interface.

The plugin extends marimo's host conformance suite, whose `host` and `scratch`
fixtures it uses. It validates mori's records and problems against the OpenAPI
document that `@mori/protocol` prints, and gives each test the programs that produce
a value, a table of one shape or another, a long text output, or a runtime binding in the
host's engine, which `--mori-engine` names. A test skips when the scratch notebook does
not offer its operation, and fails when the notebook offers it but the engine has no
program that exercises it.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from jsonschema import Draft202012Validator, FormatChecker
from contract import accepted, objects
from test_host import create_cell, edit, finish_run, notebook_path, require, start

ROOT = Path(__file__).resolve().parents[3]
BUNDLE = "application/vnd.marimo+mimebundle"

HURL_READ = "\n\n".join((
    "GET {{js_api}}/extensions/mori.value/notebooks/{{source}}/value?name=price&execution_id=unknown&update=0\n"
    "Authorization: Bearer {{js_token}}\nHTTP 412\n[Captures]\n"
    'bound_by: jsonpath "$.variable.revision.execution_id"',
    "GET {{js_api}}/extensions/mori.value/notebooks/{{source}}/value?name=price&execution_id={{bound_by}}&update=0\n"
    "Authorization: Bearer {{js_token}}\nHTTP 200",
))

# Three rows whose order by number, by text, and with a null all differ, and six rows of
# a mebibyte each, which take more than one page.
SPARSE = "SELECT 2 AS a, 'Two' AS b UNION ALL SELECT NULL, 'None' UNION ALL SELECT 10, 'Ten'"
WIDE = "SELECT n, repeat('x', 1048576) AS text FROM range(6) AS numbers(n)"

PROGRAMS: dict[str, dict[str, str | None]] = {
    "js": {
        "value": "const price = 17;",
        "table": 'const rows = [{ a: 1, b: "x" }, { a: 2, b: "y" }];\nrows',
        "sparse": (
            'const sparse = [{ a: 2, b: "Two" }, { a: null, b: "None" }, { a: 10, b: "Ten" }];\n'
            "sparse"
        ),
        "wide": (
            'const wide = Array.from({ length: 6 }, (_, n) => ({ n, text: "x".repeat(2 ** 20) }));\n'
            "wide"
        ),
        "long": 'const long = "x".repeat(20000);\nlong',
        "binding": "const rate = mori.live(0.5, { min: 0, max: 1, step: 0.1 });",
        "reader": "const twice = rate * 2;",
    },
    "lua": {
        "value": "local price = 17",
        "table": 'local rows = { { a = 1, b = "x" }, { a = 2, b = "y" } }\nrows',
        "sparse": (
            'local sparse = { { a = 2, b = "Two" }, { b = "None" }, { a = 10, b = "Ten" } }\n'
            "sparse"
        ),
        "wide": (
            "local wide = {}\n"
            'for n = 1, 6 do wide[n] = { n = n, text = string.rep("x", 2 ^ 20) } end\n'
            "wide"
        ),
        "long": 'local long = string.rep("x", 20000)\nlong',
        "binding": "local rate = mori.live(0.5, { min = 0, max = 1, step = 0.1 })",
        "reader": "local twice = rate * 2",
    },
    "cpp": {
        "value": "auto price = 17;",
        "table": (
            "struct Row { int a; string b; };\n"
            'vector<Row> rows = {{1, "x"}, {2, "y"}};\nrows'
        ),
        "sparse": (
            "struct Sparse { optional<int> a; string b; };\n"
            'vector<Sparse> sparse = {{2, "Two"}, {nullopt, "None"}, {10, "Ten"}};\nsparse'
        ),
        "wide": (
            "struct Wide { int n; string text; };\nvector<Wide> wide;\n"
            "for (int n = 0; n < 6; n++) wide.push_back({n, string(1 << 20, 'x')});\nwide"
        ),
        "long": "auto text = string(20000, 'x');\ntext",
        "binding": 'auto rate = slider("Rate", 0, 1, 0.5, 0.1);',
        "reader": "auto twice = rate * 2;",
        "result": 'auto x = slider("X", 0, 100, 20, 1);\nstat("Twice", 2 * x);',
    },
    "sql": {
        "value": "price = 17",
        "table": "SELECT 1 AS a, 'x' AS b UNION ALL SELECT 2, 'y' ORDER BY a",
        "sparse": SPARSE,
        "wide": WIDE,
        "long": "long = '" + "x" * 20000 + "'",
    },
    # The Hurl host under test reads `price` from a JavaScript notebook through the host
    # protocol: a read under a made-up revision answers 412 with the revision the name
    # holds, which the second request reads. The protocol sends a table as Arrow, so the
    # table and the long text are static files.
    "hurl": {
        "value": HURL_READ + '\n[Captures]\nprice: jsonpath "$"',
        "table": "GET {{files}}/rows.json\nHTTP 200",
        "sparse": "GET {{files}}/sparse.json\nHTTP 200",
        "wide": "GET {{files}}/wide.json\nHTTP 200",
        "long": "GET {{files}}/long.txt\nHTTP 200",
    },
    "malloy": {
        # Its own cells show tables and HTML, and only an import shows plain text.
        "long": None,
        "value": "##! experimental.givens\ngiven: price :: number is 17",
        "table": 'run: duckdb.sql("SELECT 1 AS a, \'x\' AS b UNION ALL SELECT 2, \'y\' ORDER BY a")',
        "sparse": f'run: duckdb.sql("{SPARSE}")',
        "wide": f'run: duckdb.sql("{WIDE}")',
    },
    "r": {
        "value": "price <- 17",
        "table": 'rows <- data.frame(a = c(1L, 2L), b = c("x", "y"))\nrows',
        "sparse": (
            'sparse <- data.frame(a = c(2L, NA, 10L), b = c("Two", "None", "Ten"))\nsparse'
        ),
        "wide": 'wide <- data.frame(n = 1:6, text = strrep("x", 2^20))\nwide',
        "long": 'long <- strrep("x", 20000L)\nlong',
        "binding": "rate <- mori$live(0.5, min = 0, max = 1, step = 0.1)",
        "reader": "twice <- rate * 2",
    },
    "mojo": {
        "value": "var price = 17",
        "table": (
            "@fieldwise_init\nstruct Row(Copyable, Movable):\n    var a: Int\n    var b: String\n"
            'var rows = [Row(1, String("x")), Row(2, String("y"))]\nrows'
        ),
        "sparse": (
            "@fieldwise_init\nstruct Sparse(Copyable, Movable):\n    var a: Optional[Int]\n    var b: String\n"
            'var sparse = [Sparse(Optional(2), String("Two")), Sparse(Optional[Int](None), String("None")), Sparse(Optional(10), String("Ten"))]\nsparse'
        ),
        "wide": (
            "@fieldwise_init\nstruct Wide(Copyable, Movable):\n    var n: Int\n    var text: String\n"
            'var wide = List[Wide]()\nfor n in range(6):\n    wide.append(Wide(n, String("x") * (1 << 20)))\nwide'
        ),
        "long": 'var text = String("x") * 20000\ntext',
        "binding": "var rate = mori.live(0.5, min=0.0, max=1.0, step=0.1)",
        "reader": "var twice = rate * 2.0",
    },
}
for engine in ("sql", "malloy"):
    PROGRAMS[engine]["export"] = PROGRAMS[engine]["table"]
# A composite notebook shows a JavaScript table it cannot export beside a SQL table it can.
PROGRAMS["compose"] = {
    **{name: "%%js\n" + code for name, code in PROGRAMS["js"].items()},
    "export": "%%sql\n" + PROGRAMS["sql"]["table"],
    "result": "%%cpp\n" + PROGRAMS["cpp"]["result"],
}


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--mori-engine",
        choices=sorted(PROGRAMS),
        help="The engine of the host under test, which picks its programs",
    )


def _openapi() -> dict[str, Any]:
    printed = subprocess.run(
        ["bun", str(ROOT / "packages/@mori-protocol/src/openapi.ts")],
        check=True,
        capture_output=True,
    )
    return json.loads(printed.stdout)


SPEC = _openapi()


def validate(name: str, value: Any) -> None:
    """Validates a value against a schema of mori's OpenAPI document."""
    schema = {"$ref": f"#/components/schemas/{name}", "components": SPEC["components"]}
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(value)


def mori_problem(response, status: int, kind: str) -> dict[str, Any]:
    """Checks a problem whose type is in mori's namespace."""
    assert response.status_code == status, response.text
    assert (
        response.headers["content-type"].split(";")[0].strip().lower()
        == "application/problem+json"
    )
    value = response.json()
    assert value["status"] == status
    assert value["type"] == f"urn:mori:problem:{kind}"
    return value


def extension_path(notebook: dict[str, Any], name: str) -> str:
    """The path below which the extension `name` mounts its routes for a notebook."""
    return f"/extensions/{name}" + notebook_path(notebook)


def _bundle(media: dict[str, Any] | None) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """An output's mimebundle as its representations and metadata, in either shape."""
    if media is None or media["mimetype"] != BUNDLE:
        return None
    data = json.loads(media["data"])
    if isinstance(data, list):
        return data[0], data[1] if len(data) > 1 else {}
    metadata = data.pop("__metadata__", {})
    return data, metadata


def representation(media: dict[str, Any] | None, mimetype: str) -> Any:
    """The representation of `mimetype` in an output's mimebundle, or None."""
    bundle = _bundle(media)
    return None if bundle is None else bundle[0].get(mimetype)


def metadata(media: dict[str, Any] | None, key: str) -> Any:
    """The metadata under `key` in an output's mimebundle, or None."""
    bundle = _bundle(media)
    return None if bundle is None else bundle[1].get(key)


@pytest.fixture
def program(pytestconfig: pytest.Config):
    """Returns the engine's program `name`.

    Every test asks for a program after it checked that the notebook offers the
    operation, so a missing program is an advertised operation no workload proves. An
    engine whose own cells cannot show what a test needs says so with None.
    """
    engine = pytestconfig.getoption("--mori-engine")

    def lookup(name: str) -> str:
        programs = PROGRAMS.get(engine or "", {})
        if name not in programs:
            pytest.fail(f"engine {engine!r} offers the operation but has no {name} program")
        code = programs[name]
        if code is None:
            pytest.skip(f"no cell of engine {engine!r} shows a {name} output")
        return code

    return lookup


async def ran(host, notebook: dict[str, Any], code: str) -> dict[str, Any]:
    """Runs `code` in a new cell, on a runtime it starts when none is ready, and returns what it produced.

    The result holds the cell id, its completed execution, the execution's output,
    and the variables it bound, as a fresh snapshot of the notebook stream shows them.
    """
    require(notebook, "notebook.edit", "runtime.start", "runtime.run")
    path = notebook_path(notebook)
    cell = "c" + uuid4().hex[:8]
    answer = accepted(await edit(host, path, [create_cell(cell, code)]), 200, "EditResponse")
    async with host.watch(path + "/events") as watch:
        opened = await watch.ready()
        runtimes = objects(opened, "runtime")
        if not any(runtime["state"]["status"] == "ready" for runtime in runtimes):
            await start(host, path, watch)
        key = uuid4().hex
        run = accepted(
            await host.request(
                "POST",
                path + "/runtime/runs",
                key=key,
                json={"cells": [{"id": cell, "etag": answer["cells"][cell]["etag"]}]},
            ),
            202,
            "Run",
        )
        await finish_run(watch, run, key, "succeeded")
    snapshot = await host.snapshot(path + "/events")
    executions = [
        frame.message()["execution"]
        for frame in snapshot
        if frame.event == "execution"
        and frame.message()["execution"]["cell_id"] == cell
        and frame.message()["execution"]["state"]["status"] == "completed"
    ]
    assert executions, "the cell's execution is not in the snapshot"
    execution = executions[-1]
    owned = lambda kind: [  # noqa: E731
        frame.message()[kind]
        for frame in snapshot
        if frame.event == kind and frame.message()[kind]["execution_id"] == execution["id"]
    ]
    outputs = owned("output")
    return {
        "cell": cell,
        "execution": execution,
        "output": outputs[-1] if outputs else None,
        "variables": owned("variable"),
        "snapshot": snapshot,
    }
