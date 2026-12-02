import marimo

__generated_with = "0.26.0"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo
    import collections
    import difflib
    import html
    import importlib
    import inspect
    import math
    import re

    return collections, difflib, html, importlib, inspect, math, mo, re


@app.cell
def _(mo):
    mo.md(r"""
    # Reading the standard library

    Python ships with its own corpus: the docstrings of every module, class, and
    function in the standard library. This notebook reads the modules you list,
    counts their words, and checks two laws of language on them. Zipf's law says
    the n-th most common word appears about 1/n as often as the most common one.
    Heaps' law says vocabulary keeps growing, ever more slowly, as a text gets
    longer.

    The corpus comes from the Python running marimo, so it needs no download.
    """)
    return


@app.cell
def _():
    modules = "argparse ast asyncio collections contextlib csv dataclasses datetime decimal enum fractions functools heapq inspect itertools json logging pathlib random re shutil sqlite3 statistics string subprocess textwrap typing unittest zipfile"
    return (modules,)


@app.cell
def _():
    min_length = 3  # shortest word to count
    drop_stopwords = True
    top_n = 20  # words in the frequency chart
    return drop_stopwords, min_length, top_n


@app.cell
def _(importlib, inspect, modules):
    def docs_of(name):
        """Docstrings of a module and of its public classes, functions, and methods."""
        module = importlib.import_module(name)
        texts = [inspect.getdoc(module) or ""]
        for attribute in sorted(dir(module)):
            value = getattr(module, attribute, None)
            if attribute.startswith("_") or getattr(value, "__module__", None) != module.__name__:
                continue
            if inspect.isclass(value) or inspect.isfunction(value):
                texts.append(inspect.getdoc(value) or "")
            if inspect.isclass(value):
                for member, method in sorted(vars(value).items()):
                    if not member.startswith("_") and inspect.isfunction(method):
                        texts.append(inspect.getdoc(method) or "")
        return "\n\n".join(text for text in texts if text)

    corpus = {name: docs_of(name) for name in modules.split()}
    return (corpus,)


@app.cell
def _(collections, corpus, drop_stopwords, min_length, re):
    stopwords = set(
        "the and for that this with from are not you can when its into which then than "
        "but also will has have been was were any all each one their other such may use "
        "used using should would there these those only more most some what where who "
        "how does see none true false return returns".split()
    )

    def words_of(text):
        found = re.findall(r"[a-z][a-z_]*[a-z]", text.lower())
        return [
            word
            for word in found
            if len(word) >= min_length and not (drop_stopwords and word in stopwords)
        ]

    tokens = {name: words_of(text) for name, text in corpus.items()}
    everything = [word for words in tokens.values() for word in words]
    counts = collections.Counter(everything)
    return counts, everything, tokens


@app.cell
def corpus_size(counts, everything, mo, tokens):
    mo.md(f"""
    The {len(tokens)} modules hold **{len(everything):,}** words and
    **{len(counts):,}** distinct ones. **{sum(1 for c in counts.values() if c == 1):,}**
    of them appear exactly once.
    """)
    return


@app.cell
def _(math, mo):
    def bars(rows, label, width=680, pad=120, row=18):
        """Horizontal bars for (name, value) rows."""
        top = max(value for _, value in rows) or 1
        height = row * len(rows) + 30
        marks = "".join(
            f'<text x="{pad - 8}" y="{24 + i * row + 12}" font-size="11" text-anchor="end" fill="#111a4a">{name}</text>'
            f'<rect x="{pad}" y="{24 + i * row + 2}" width="{(width - pad - 50) * value / top:.1f}" height="{row - 5}" rx="2" fill="#44b48b"/>'
            f'<text x="{pad + (width - pad - 50) * value / top + 6:.1f}" y="{24 + i * row + 12}" font-size="11" fill="#6b7089">{value:,}</text>'
            for i, (name, value) in enumerate(rows)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" aria-label="{label}" '
            f'font-family="system-ui, sans-serif"><text x="{pad}" y="14" font-size="12" fill="#6b7089">{label}</text>{marks}</svg>'
        )

    def loglog(points, fit, label, xlabel, width=680, height=280, pad=48):
        """Points and a fitted line on log scales."""
        lx = [math.log10(x) for x, _ in points]
        ly = [math.log10(y) for _, y in points]
        sx = lambda v: pad + (v - min(lx)) / (max(lx) - min(lx) or 1) * (width - 2 * pad)
        sy = lambda v: height - pad - (v - min(ly)) / (max(ly) - min(ly) or 1) * (height - 2 * pad)
        dots = "".join(
            f'<circle cx="{sx(a):.1f}" cy="{sy(b):.1f}" r="2.2" fill="#111a4a" fill-opacity="0.5"/>'
            for a, b in zip(lx, ly)
        )
        (x0, y0), (x1, y1) = fit
        line = f'<line x1="{sx(x0):.1f}" y1="{sy(y0):.1f}" x2="{sx(x1):.1f}" y2="{sy(y1):.1f}" stroke="#ec652b" stroke-width="2"/>'
        ticks = "".join(
            f'<text x="{sx(p):.1f}" y="{height - 20}" font-size="11" text-anchor="middle" fill="#6b7089">{10 ** p:,.0f}</text>'
            for p in range(int(min(lx)), int(max(lx)) + 1)
        )
        return mo.Html(
            f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" aria-label="{label}" '
            f'font-family="system-ui, sans-serif"><text x="{pad}" y="16" font-size="12" fill="#6b7089">{label}</text>'
            f'<line x1="{pad}" x2="{width - pad}" y1="{height - pad}" y2="{height - pad}" stroke="#c9cbd3"/>'
            f'{dots}{line}{ticks}<text x="{width - pad}" y="{height - 6}" font-size="11" text-anchor="end" fill="#6b7089">{xlabel}</text></svg>'
        )

    return bars, loglog


@app.cell
def top_words(bars, counts, top_n):
    bars(counts.most_common(top_n), f"The {top_n} most common words")
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## Zipf's law

    Frequency against rank on log scales. A straight line with slope near −1 is
    Zipf's law. The orange line is the least-squares fit over the first thousand
    ranks.
    """)
    return


@app.cell
def _(counts, math):
    def fit_line(xs, ys):
        n = len(xs)
        mx, my = sum(xs) / n, sum(ys) / n
        slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
        return slope, my - slope * mx

    ranked = [(rank, count) for rank, (_, count) in enumerate(counts.most_common(), start=1)]
    _head = ranked[:1000]
    zipf_slope, _intercept = fit_line(
        [math.log10(r) for r, _ in _head], [math.log10(c) for _, c in _head]
    )
    zipf_fit = (
        (0.0, _intercept),
        (math.log10(len(ranked)), _intercept + zipf_slope * math.log10(len(ranked))),
    )
    return fit_line, ranked, zipf_fit, zipf_slope


@app.cell
def zipf_chart(loglog, ranked, zipf_fit, zipf_slope):
    loglog(ranked, zipf_fit, f"Word frequency by rank, fitted slope {zipf_slope:.2f}", "rank")
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## Heaps' law

    Distinct words seen against words read, as the modules are read one after
    another. The fitted exponent says how fast new words keep arriving: 1 would
    mean every word is new, 0 that the vocabulary is closed.
    """)
    return


@app.cell
def _(everything, fit_line, math):
    growth = []
    _seen = set()
    for _index, _word in enumerate(everything, start=1):
        _seen.add(_word)
        if _index % 250 == 0:
            growth.append((_index, len(_seen)))
    heaps_beta, _k = fit_line([math.log10(n) for n, _ in growth], [math.log10(v) for _, v in growth])
    heaps_fit = (
        (math.log10(growth[0][0]), _k + heaps_beta * math.log10(growth[0][0])),
        (math.log10(growth[-1][0]), _k + heaps_beta * math.log10(growth[-1][0])),
    )
    return growth, heaps_beta, heaps_fit


@app.cell
def heaps_chart(growth, heaps_beta, heaps_fit, loglog):
    loglog(growth, heaps_fit, f"Vocabulary against words read, fitted exponent {heaps_beta:.2f}", "words read")
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## Each module's voice

    The words a module uses far more than the rest of the corpus, by tf-idf, and
    the share of its vocabulary it uses only once.
    """)
    return


@app.cell
def module_table(collections, math, mo, tokens):
    _documents = {name: collections.Counter(words) for name, words in tokens.items()}
    _spread = collections.Counter(word for counter in _documents.values() for word in counter)

    def distinctive(counter, size=3):
        scores = {
            word: count / sum(counter.values()) * math.log(len(_documents) / _spread[word])
            for word, count in counter.items()
            if count >= 3
        }
        return ", ".join(sorted(scores, key=scores.get, reverse=True)[:size])

    _rows = "".join(
        f"| `{name}` | {sum(counter.values()):,} | {len(counter):,} | "
        f"{sum(1 for c in counter.values() if c == 1) / max(1, len(counter)):.0%} | {distinctive(counter)} |\n"
        for name, counter in sorted(_documents.items(), key=lambda item: -sum(item[1].values()))
    )
    mo.md("| Module | Words | Distinct | Used once | Distinctive words |\n|---|---|---|---|---|\n" + _rows)
    return


@app.cell
def _(mo):
    mo.md(r"""
    ## A word in context

    The next cell asks for a word and lines up every place it appears, with the
    module it came from. Answer it under **Pending prompts** in Inputs, or in the
    cell itself.
    """)
    return


@app.cell
def concordance(corpus, counts, difflib, html, mo, re):
    word = input("Word to look up: ").strip().lower()
    _hits = []
    for _name, _text in corpus.items():
        _flat = " ".join(_text.split())
        for _match in re.finditer(rf"\b{re.escape(word)}\b", _flat, flags=re.IGNORECASE):
            _hits.append(
                (_name, _flat[max(0, _match.start() - 30) : _match.start()], _match.group(), _flat[_match.end() : _match.end() + 30])
            )
    if _hits:
        _rows = "".join(
            f'<tr><td style="color:#6b7089;padding-right:1em">{_name}</td>'
            f'<td style="text-align:right;white-space:pre">{html.escape(_left)}</td>'
            f'<td style="font-weight:600;color:#111a4a;padding:0 .35em">{html.escape(_found)}</td>'
            f'<td style="white-space:pre">{html.escape(_right)}</td></tr>'
            for _name, _left, _found, _right in _hits[:15]
        )
        _context = mo.Html(
            f"<p><strong>{html.escape(word)}</strong> appears {len(_hits)} times."
            + (" The first 15:" if len(_hits) > 15 else "")
            + '</p><table style="font: 12px/1.6 ui-monospace, monospace; border-collapse: collapse">'
            + _rows
            + "</table>"
        )
    else:
        _close = difflib.get_close_matches(word, counts.keys(), n=5)
        _context = mo.md(
            f"**{word}** does not appear."
            + (f" Did you mean {', '.join(_close)}?" if _close else "")
        )
    _context
    return (word,)


if __name__ == "__main__":
    app.run()
