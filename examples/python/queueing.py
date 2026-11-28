import marimo

__generated_with = "0.26.0"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo
    import random

    return mo, random


@app.cell
def _(mo):
    mo.md(r"""
    # Checkout queue

    A discrete-event simulation of one queue. Arrivals and service times
    come from a seeded generator, so a run is reproducible until you change
    `seed`, `arrival_rate`, or `servers`.
    """)


@app.cell
def _():
    seed = 7
    customers = 400
    return customers, seed


@app.cell
def _():
    arrival_rate = 0.9
    service_rate = 0.5
    servers = 2
    return arrival_rate, servers, service_rate


@app.cell
def _(arrival_rate, customers, random, seed, service_rate):
    rng = random.Random(seed)
    arrivals = []
    clock = 0.0
    for _ in range(customers):
        clock += rng.expovariate(arrival_rate)
        arrivals.append((clock, rng.expovariate(service_rate)))
    return (arrivals,)


@app.cell
def _(arrivals, servers):
    free_at = [0.0] * servers
    waits = []
    for arrived, service in arrivals:
        lane = min(range(servers), key=lambda index: free_at[index])
        start = max(arrived, free_at[lane])
        waits.append(start - arrived)
        free_at[lane] = start + service
    return (waits,)


@app.cell
def _(waits):
    ordered = sorted(waits)
    summary = {
        "mean wait": sum(waits) / len(waits),
        "median wait": ordered[len(ordered) // 2],
        "p95 wait": ordered[int(len(ordered) * 0.95)],
        "waited at all": sum(1 for w in waits if w > 0) / len(waits),
    }
    return (summary,)


@app.cell
def _(mo, waits):
    def histogram(values, bins=24, width=640, height=200, pad=28):
        top = max(values) or 1.0
        counts = [0] * bins
        for value in values:
            counts[min(bins - 1, int(value / top * bins))] += 1
        peak = max(counts)
        bar = (width - 2 * pad) / bins
        bars = "".join(
            f'<rect x="{pad + i * bar + 1:.1f}" '
            f'y="{height - pad - c / peak * (height - 2 * pad):.1f}" '
            f'width="{bar - 2:.1f}" height="{c / peak * (height - 2 * pad):.1f}" '
            f'rx="2" fill="#44b48b"/>'
            for i, c in enumerate(counts)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" '
            f'font-family="Inter, sans-serif">{bars}'
            f'<line x1="{pad}" x2="{width - pad}" y1="{height - pad}" '
            f'y2="{height - pad}" stroke="#e3e4e8"/>'
            f'<text x="{pad}" y="{height - 8}" font-size="11" fill="#7c7f88">0</text>'
            f'<text x="{width - pad}" y="{height - 8}" font-size="11" '
            f'text-anchor="end" fill="#7c7f88">{top:.1f} min</text></svg>'
        )

    histogram(waits)


@app.cell
def _(mo, servers, summary):
    rows = "".join(
        f"| {name} | {value:.2f} |" + "\n" if name != "waited at all"
        else f"| {name} | {value:.0%} |\n"
        for name, value in summary.items()
    )
    mo.md(f"With **{servers}** servers:\n\n| measure | value |\n|---|---|\n{rows}")


if __name__ == "__main__":
    app.run()
