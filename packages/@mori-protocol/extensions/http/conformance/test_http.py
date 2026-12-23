"""The exchange an HTTP cell's output describes."""

from __future__ import annotations

import pytest
from mori_fixtures import metadata, ran, representation, validate
from test_host import require


async def test_output_describes_its_exchange(host, scratch, program, pytestconfig):
    if pytestconfig.getoption("--mori-engine") != "hurl":
        pytest.skip("the engine sends no HTTP requests")
    require(scratch, "runtime.run")

    produced = await ran(host, scratch, program("table"))

    media = produced["output"]["media"]
    exchange = metadata(media, "mori.http")
    assert exchange is not None, "the output does not describe its exchange"
    validate("MoriHttpExchange", exchange)
    assert (exchange["method"], exchange["status"]) == ("GET", 200)
    assert representation(media, "text/html") or representation(media, "text/plain")
