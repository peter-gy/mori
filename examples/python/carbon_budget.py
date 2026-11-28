import marimo

__generated_with = "0.26.0"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo
    import math

    return math, mo


@app.cell
def _(mo):
    mo.md(r"""
    # Carbon budget

    A remaining-budget model in plain Python. Change `emissions_cut` or
    `start_year` and every downstream cell goes stale until it runs again.
    """)


@app.cell
def _():
    start_year = 2026
    horizon = 40
    return horizon, start_year


@app.cell
def _():
    emissions_now = 41.6
    emissions_cut = 0.045
    return emissions_cut, emissions_now


@app.cell
def _():
    budget_15c = 130.0
    budget_2c = 870.0
    return budget_15c, budget_2c


@app.cell
def _(emissions_cut, emissions_now, horizon, start_year):
    pathway = [
        (start_year + year, emissions_now * (1 - emissions_cut) ** year)
        for year in range(horizon + 1)
    ]
    return (pathway,)


@app.cell
def _(pathway):
    cumulative = []
    total = 0.0
    for _year, _gt in pathway:
        total += _gt
        cumulative.append((_year, total))
    return (cumulative,)


@app.cell
def _(budget_15c, budget_2c, cumulative):
    def exhausted(budget):
        for year, spent in cumulative:
            if spent >= budget:
                return year
        return None

    year_15c = exhausted(budget_15c)
    year_2c = exhausted(budget_2c)
    return year_15c, year_2c


@app.cell
def _(budget_15c, budget_2c, cumulative, math, mo):
    def chart(points, budgets, width=640, height=240, pad=36):
        top = max(max(v for _, v in points), max(budgets)) * 1.08
        x0, x1 = points[0][0], points[-1][0]
        sx = lambda x: pad + (x - x0) / (x1 - x0) * (width - 2 * pad)
        sy = lambda y: height - pad - y / top * (height - 2 * pad)
        line = " ".join(f"{sx(x):.1f},{sy(y):.1f}" for x, y in points)
        rules = "".join(
            f'<line x1="{pad}" x2="{width - pad}" y1="{sy(b):.1f}" y2="{sy(b):.1f}" '
            f'stroke="#ec652b" stroke-dasharray="4 4"/>'
            f'<text x="{width - pad}" y="{sy(b) - 6:.1f}" text-anchor="end" '
            f'font-size="11" fill="#ec652b">{b:.0f} Gt</text>'
            for b in budgets
        )
        ticks = "".join(
            f'<text x="{sx(x):.1f}" y="{height - 12}" text-anchor="middle" '
            f'font-size="11" fill="#7c7f88">{x}</text>'
            for x in range(x0, x1 + 1, max(1, math.ceil((x1 - x0) / 6)))
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" '
            f'font-family="Inter, sans-serif">'
            f'<line x1="{pad}" x2="{width - pad}" y1="{height - pad}" '
            f'y2="{height - pad}" stroke="#e3e4e8"/>{rules}'
            f'<polyline points="{line}" fill="none" stroke="#111a4a" '
            f'stroke-width="2"/>{ticks}</svg>'
        )

    chart(cumulative, [budget_15c, budget_2c])


@app.cell
def _(emissions_cut, mo, year_15c, year_2c):
    def when(year):
        return f"**{year}**" if year is not None else "not within the horizon"

    mo.md(
        f"""
        With a yearly cut of **{emissions_cut:.1%}**, the 1.5 °C budget runs
        out in {when(year_15c)} and the 2 °C budget in {when(year_2c)}.
        """
    )


if __name__ == "__main__":
    app.run()
