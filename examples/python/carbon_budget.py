import marimo

__generated_with = "0.26.0"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo

    return (mo,)


@app.cell
def _(mo):
    mo.md(r"""
    # Carbon budget

    Warming tracks the total carbon dioxide humanity has emitted, roughly 0.45 °C
    for every thousand gigatonnes. That makes a temperature limit a budget: a
    fixed amount of CO₂ left to emit. This document derives the budget for three
    limits, spends it along three pathways to net zero, and reads off the peak
    warming each pathway locks in.

    The starting values follow the 2025 *Indicators of Global Climate Change*
    update. They are round numbers for exploration, not a forecast.
    """)
    return


@app.cell
def _():
    start_year = 2026
    emissions_now = 42.0  # Gt CO2 per year, fossil fuels and land use
    return emissions_now, start_year


@app.cell
def _():
    net_zero_year = 2050
    delay_years = 8  # years the delayed pathway holds emissions flat
    return delay_years, net_zero_year


@app.cell
def _():
    warming_now = 1.36  # °C of human-caused warming so far
    tcre = 0.45  # °C per 1000 Gt CO2
    other_gases = 0.08  # °C more from methane and other gases on the way down
    return other_gases, tcre, warming_now


@app.cell
def _():
    limit_low = 1.5
    limit_mid = 1.7
    limit_high = 2.0
    return limit_high, limit_low, limit_mid


@app.cell
def _(limit_high, limit_low, limit_mid, mo, other_gases, tcre, warming_now):
    budgets = {
        f"{limit:g} °C": max(0.0, (limit - warming_now - other_gases) / tcre * 1000)
        for limit in (limit_low, limit_mid, limit_high)
    }
    mo.md(
        "Remaining budgets: "
        + ", ".join(f"**{amount:,.0f} Gt CO2** for {name}" for name, amount in budgets.items())
        + "."
    )
    return (budgets,)


@app.cell
def _(emissions_now, mo, net_zero_year, pathways, start_year, years):
    _year = max(start_year, net_zero_year - 1)
    _last = pathways["steady percentage"][years.index(_year)]
    mo.md(f"""
    ## Three ways down

    - **Straight line** cuts the same amount every year until net zero.
    - **Steady percentage** cuts the same share every year, fast at first, down
      to {_last:.2f} Gt CO2 in {_year}, {_last / emissions_now:.0%} of today's
      emissions, and stops in the net-zero year.
    - **Delayed** holds emissions flat for `delay_years`, then falls in a
      straight line to reach net zero on time.
    """)
    return


@app.cell
def _(delay_years, emissions_now, net_zero_year, start_year):
    # Through a decade after net zero, by when every pathway has stopped emitting.
    years = list(range(start_year, max(net_zero_year, start_year + 5) + 11))
    _span = max(1, net_zero_year - start_year)
    _rate = 1 - 0.1 ** (1 / _span)
    _turn = min(start_year + delay_years, net_zero_year - 1)

    pathways = {
        "straight line": [
            max(0.0, emissions_now * (1 - (year - start_year) / _span)) for year in years
        ],
        "steady percentage": [
            emissions_now * (1 - _rate) ** (year - start_year) if year < net_zero_year else 0.0
            for year in years
        ],
        "delayed": [
            emissions_now
            if year <= _turn
            else max(0.0, emissions_now * (1 - (year - _turn) / (net_zero_year - _turn)))
            for year in years
        ],
    }
    return pathways, years


@app.cell
def _(pathways):
    cumulative = {}
    for _name, _series in pathways.items():
        _total = 0.0
        cumulative[_name] = []
        for _value in _series:
            _total += _value
            cumulative[_name].append(_total)
    return (cumulative,)


@app.cell
def _(mo):
    # The first three series colors of mori's chart theme, which mori shows in their
    # dark values when the reader's theme is dark.
    colors = {"straight line": "#009172", "steady percentage": "#5366ce", "delayed": "#d16022"}

    def line_chart(years, series, rules=(), unit="", width=680, height=260, pad=44):
        """Lines per named series, with dashed horizontal rules at labelled values."""
        top = max([max(values) for values in series.values()] + [value for _, value in rules]) * 1.08
        sx = lambda year: pad + (year - years[0]) / (years[-1] - years[0]) * (width - 2 * pad)
        sy = lambda value: height - pad - value / top * (height - 2 * pad)
        lines = "".join(
            f'<polyline fill="none" stroke="{colors[name]}" stroke-width="2" points="'
            + " ".join(f"{sx(year):.1f},{sy(value):.1f}" for year, value in zip(years, values))
            + '"/>'
            for name, values in series.items()
        )
        guides = "".join(
            f'<line x1="{pad}" x2="{width - pad}" y1="{sy(value):.1f}" y2="{sy(value):.1f}" stroke="#b9bdc7" stroke-dasharray="4 4"/>'
            f'<text x="{width - pad}" y="{sy(value) - 5:.1f}" font-size="11" text-anchor="end" fill="#6f737d">{label}</text>'
            for label, value in rules
        )
        ticks = "".join(
            f'<text x="{sx(year):.1f}" y="{height - 18}" font-size="11" text-anchor="middle" fill="#6f737d">{year}</text>'
            for year in range(years[0] - years[0] % 10 + 10, years[-1] + 1, 10)
        )
        legend = "".join(
            f'<rect x="{pad + i * 150}" y="8" width="10" height="10" fill="{colors[name]}"/>'
            f'<text x="{pad + i * 150 + 14}" y="17" font-size="11" fill="#6f737d">{name}</text>'
            for i, name in enumerate(series)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" aria-label="{unit}" '
            f'font-family="system-ui, sans-serif">{legend}'
            f'<line x1="{pad}" x2="{width - pad}" y1="{height - pad}" y2="{height - pad}" stroke="#b9bdc7"/>'
            f'{guides}{lines}{ticks}'
            f'<text x="{pad}" y="{pad - 8}" font-size="11" fill="#6f737d">{unit}</text></svg>'
        )

    return (line_chart,)


@app.cell
def emissions_chart(line_chart, pathways, years):
    line_chart(years, pathways, unit="Gt CO2 per year")
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## Spending the budget

    Cumulative emissions from the start year, against what is left for each
    temperature limit. Where a line crosses a rule, that budget is gone.
    """)
    return


@app.cell
def budget_chart(budgets, cumulative, line_chart, years):
    line_chart(
        years,
        cumulative,
        rules=list(budgets.items()),
        unit="Gt CO2 emitted since the start year",
    )
    return


@app.cell
def _(budgets, cumulative, other_gases, tcre, warming_now, years):
    def exhausted(series, budget):
        return next((year for year, total in zip(years, series) if total >= budget), None)

    outcomes = [
        {
            "pathway": name,
            "emitted": series[-1],
            "peak warming": warming_now + other_gases + tcre * series[-1] / 1000,
            "budgets gone": {limit: exhausted(series, amount) for limit, amount in budgets.items()},
        }
        for name, series in cumulative.items()
    ]
    return (outcomes,)


@app.cell
def outcome_table(budgets, mo, outcomes):
    _when = lambda year: str(year) if year else "kept"
    _rows = "".join(
        f'| {o["pathway"]} | {o["emitted"]:,.0f} | {o["peak warming"]:.2f} °C | '
        + " | ".join(_when(year) for year in o["budgets gone"].values())
        + " |\n"
        for o in outcomes
    )
    mo.md(
        "| Pathway | Gt CO2 | Peak warming | "
        + " | ".join(f"{limit} budget" for limit in budgets)
        + " |\n|---|---|---|"
        + "---|" * len(budgets)
        + "\n"
        + _rows
    )
    return


@app.cell
def verdict(budgets, emissions_now, mo, net_zero_year, outcomes, start_year):
    # A straight line to zero emits half of today's rate for every year it takes.
    _first_limit, _first_budget = next(iter(budgets.items()))
    _years_for_first = 2 * _first_budget / emissions_now
    _best = min(outcomes, key=lambda o: o["peak warming"])
    _delayed = next(o for o in outcomes if o["pathway"] == "delayed")
    mo.md(f"""
    Reaching net zero in **{net_zero_year}**, the {_best["pathway"]} pathway peaks
    lowest, at **{_best["peak warming"]:.2f} °C**. Waiting costs
    **{_delayed["peak warming"] - _best["peak warming"]:.2f} °C** on top of it.
    To keep within the {_first_limit} budget in a straight line, emissions would
    have to reach zero by **{start_year + _years_for_first:.0f}**.
    """)
    return


if __name__ == "__main__":
    app.run()
