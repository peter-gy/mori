import marimo

__generated_with = "0.26.0"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo
    import math
    import random
    import statistics

    return math, mo, random, statistics


@app.cell
def _(mo):
    mo.md(r"""
    # Checkout queue

    A grocery store is open from 08:00 to 21:00. Customers arrive faster at lunch
    and after work, each till serves one customer at a time, and a customer who
    finds too long a line walks out. This document simulates a day at the tills,
    one customer at a time, and then asks how many tills keep the wait short.

    Every number below comes from a seeded generator, so a run is reproducible
    until you change a parameter.
    """)
    return


@app.cell
def _():
    seed = 7
    replications = 40  # simulated days per staffing level
    return replications, seed


@app.cell
def _():
    tills = 3
    mean_service = 2.4  # minutes per customer
    peak_arrivals = 1.5  # customers per minute at the evening rush
    max_queue = 10  # customers in line before newcomers walk out
    return max_queue, mean_service, peak_arrivals, tills


@app.cell
def _(math, peak_arrivals):
    opening = 8 * 60
    closing = 21 * 60

    def arrival_rate(minute):
        """Customers per minute at a minute of the day."""
        hour = minute / 60
        lunch = 0.75 * math.exp(-((hour - 12.75) ** 2) / (2 * 0.8**2))
        evening = math.exp(-((hour - 18) ** 2) / (2 * 1.1**2))
        return peak_arrivals * (0.28 + lunch + evening) / 1.28

    return arrival_rate, closing, opening


@app.cell
def _(
    arrival_rate,
    closing,
    math,
    max_queue,
    mean_service,
    opening,
    random,
    seed,
    tills,
):
    def simulate(tills, seed):
        """One day of customers, each with arrival, wait, and whether they stayed."""
        rng = random.Random(seed)
        top = max(arrival_rate(minute) for minute in range(opening, closing))
        free_at = [float(opening)] * tills
        waiting = []
        customers = []
        clock = float(opening)
        while True:
            clock += rng.expovariate(top)
            if clock >= closing:
                return customers
            if rng.random() > arrival_rate(clock) / top:
                continue
            waiting = [start for start in waiting if start > clock]
            if len(waiting) >= max_queue:
                customers.append({"arrived": clock, "wait": None, "stayed": False})
                continue
            lane = min(range(tills), key=lambda index: free_at[index])
            start = max(clock, free_at[lane])
            service = rng.lognormvariate(math.log(mean_service) - 0.08, 0.4)
            free_at[lane] = start + service
            if start > clock:
                waiting.append(start)
            customers.append({"arrived": clock, "wait": start - clock, "stayed": True})

    day = simulate(tills, seed)
    return day, simulate


@app.cell
def _(day, statistics):
    def describe(customers):
        waits = sorted(c["wait"] for c in customers if c["stayed"])
        return {
            "customers": len(customers),
            "mean wait": statistics.fmean(waits),
            "median wait": statistics.median(waits),
            "p95 wait": waits[int(len(waits) * 0.95)],
            "waited at all": sum(1 for w in waits if w > 0.05) / len(waits),
            "walked out": sum(1 for c in customers if not c["stayed"]) / len(customers),
        }

    summary = describe(day)
    return describe, summary


@app.cell
def day_summary(mo, summary, tills):
    mo.md(f"""
    ## One day with {tills} tills

    | Measure | Value |
    |---|---|
    | Customers | {summary["customers"]:,} |
    | Mean wait | {summary["mean wait"]:.1f} min |
    | Median wait | {summary["median wait"]:.1f} min |
    | 95th percentile wait | {summary["p95 wait"]:.1f} min |
    | Customers who waited | {summary["waited at all"]:.0%} |
    | Customers who walked out | {summary["walked out"]:.1%} |
    """)
    return


@app.cell
def _(arrival_rate, closing, day, mo, opening):
    def timeline(customers, width=680, height=260, pad=40):
        """Each customer's wait by arrival time, over the arrival rate."""
        top = max(max((c["wait"] or 0) for c in customers), 1.0)
        rate_top = max(arrival_rate(m) for m in range(opening, closing))
        sx = lambda minute: pad + (minute - opening) / (closing - opening) * (width - 2 * pad)
        sy = lambda value: height - pad - value / top * (height - 2 * pad)
        rate = " ".join(
            f"{sx(m):.1f},{height - pad - arrival_rate(m) / rate_top * (height - 2 * pad):.1f}"
            for m in range(opening, closing + 1, 5)
        )
        dots = "".join(
            f'<circle cx="{sx(c["arrived"]):.1f}" cy="{sy(c["wait"]):.1f}" r="2" fill="#111a4a" fill-opacity="0.45"/>'
            if c["stayed"]
            else f'<path d="M{sx(c["arrived"]) - 3:.1f},{pad - 12} l6,6 m0,-6 l-6,6" stroke="#d16022" stroke-width="1.5"/>'
            for c in customers
        )
        hours = "".join(
            f'<text x="{sx(h * 60):.1f}" y="{height - 16}" font-size="11" text-anchor="middle" fill="#6f737d">{h}:00</text>'
            for h in range(8, 22, 2)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" '
            f'aria-label="Waits through the day" font-family="system-ui, sans-serif">'
            f'<polygon points="{sx(opening):.1f},{height - pad} {rate} {sx(closing):.1f},{height - pad}" fill="#009172" fill-opacity="0.15"/>'
            f'<line x1="{pad}" x2="{width - pad}" y1="{height - pad}" y2="{height - pad}" stroke="#b9bdc7"/>'
            f"{dots}{hours}"
            f'<text x="{pad}" y="16" font-size="12" fill="#6f737d">wait, up to {top:.0f} min · '
            f'shaded: arrival rate · <tspan fill="#d16022">×</tspan> walked out</text></svg>'
        )

    timeline(day)
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## How many tills?

    The same day, replayed with one to six tills over many seeds. Each row
    averages the replications, so one lucky day does not decide the staffing.
    """)
    return


@app.cell
def _(describe, replications, seed, simulate, statistics):
    staffing = []
    for _count in range(1, 7):
        _days = [describe(simulate(_count, seed + _n)) for _n in range(replications)]
        staffing.append(
            {
                "tills": _count,
                "p95 wait": statistics.fmean(d["p95 wait"] for d in _days),
                "mean wait": statistics.fmean(d["mean wait"] for d in _days),
                "walked out": statistics.fmean(d["walked out"] for d in _days),
            }
        )
    return (staffing,)


@app.cell
def _():
    target_p95 = 5.0  # minutes most customers should wait at most
    return (target_p95,)


@app.cell
def _(mo, staffing, target_p95):
    def staffing_chart(rows, target, width=680, height=220, pad=40):
        top = max(max(r["p95 wait"] for r in rows), target) * 1.1
        band = (width - 2 * pad) / len(rows)
        sy = lambda value: height - pad - value / top * (height - 2 * pad)
        bars = "".join(
            f'<rect x="{pad + i * band + 8:.1f}" y="{sy(r["p95 wait"]):.1f}" width="{band - 16:.1f}" '
            f'height="{height - pad - sy(r["p95 wait"]):.1f}" rx="2" '
            f'fill="{"#009172" if r["p95 wait"] <= target else "#5366ce"}"/>'
            f'<text x="{pad + (i + 0.5) * band:.1f}" y="{height - 18}" font-size="11" text-anchor="middle" fill="#6f737d">{r["tills"]} till{"s" if r["tills"] > 1 else ""}</text>'
            f'<text x="{pad + (i + 0.5) * band:.1f}" y="{sy(r["p95 wait"]) - 6:.1f}" font-size="11" text-anchor="middle" fill="#111a4a">{r["p95 wait"]:.1f}</text>'
            for i, r in enumerate(rows)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" '
            f'aria-label="95th percentile wait by tills" font-family="system-ui, sans-serif">{bars}'
            f'<line x1="{pad}" x2="{width - pad}" y1="{sy(target):.1f}" y2="{sy(target):.1f}" stroke="#d16022" stroke-dasharray="4 4"/>'
            f'<text x="{width - pad}" y="{sy(target) - 6:.1f}" font-size="11" text-anchor="end" fill="#3b3e47">target {target:g} min</text>'
            f'<text x="{pad}" y="16" font-size="12" fill="#6f737d">95th percentile wait in minutes</text></svg>'
        )

    staffing_chart(staffing, target_p95)
    return


@app.cell
def advice(mo, staffing, target_p95, tills):
    _enough = next((r for r in staffing if r["p95 wait"] <= target_p95), None)
    _rows = "".join(
        f'| {r["tills"]} | {r["mean wait"]:.1f} | {r["p95 wait"]:.1f} | {r["walked out"]:.1%} |\n'
        for r in staffing
    )
    _advice = (
        f"**{_enough['tills']} tills** keep the 95th percentile wait under {target_p95:.0f} minutes"
        + (f", {_enough['tills'] - tills:+d} against today's {tills}." if _enough["tills"] != tills else ", as today.")
        if _enough
        else f"Even six tills leave the 95th percentile above {target_p95:.0f} minutes."
    )
    mo.md(
        f"{_advice}\n\n| Tills | Mean wait, min | 95th percentile, min | Walked out |\n|---|---|---|---|\n{_rows}"
    )
    return


if __name__ == "__main__":
    app.run()
