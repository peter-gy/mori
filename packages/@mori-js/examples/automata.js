// @cell intro
md`# Elementary cellular automata

A row of cells, each on or off. At every step a cell looks at itself and its two
neighbours, eight possible patterns in all, and the **rule** says which patterns
turn it on. The rule's number spells those eight answers in binary, so 256 rules
cover every possibility. A few lines of logic give rise to stripes, triangles,
chaos, and, in rule 110, structures that can compute anything.

Drag \`rule\` under **Inputs**, switch \`start\` between \`"single"\` and
\`"random"\`, or turn \`wrap\` off to make the edges dead.`

// @cell rule
const rule = mori.live(110, { min: 0, max: 255, step: 1 });

// @cell start
// "single" starts from one live cell in the middle, "random" from a seeded mix.
const start = mori.live("single");

// @cell wrap
// Whether the row wraps around, so the edges are neighbours.
const wrap = mori.live(true);

// @cell size
const width = 221;
const steps = 110;
const density = 0.5;
const seed = 7;

// @cell engine
/** The next row of `cells` under `rule`. */
function advance(cells, rule, wrap) {
  const n = cells.length;
  const next = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const left = i > 0 ? cells[i - 1] : wrap ? cells[n - 1] : 0;
    const right = i < n - 1 ? cells[i + 1] : wrap ? cells[0] : 0;
    next[i] = (rule >> ((left << 2) | (cells[i] << 1) | right)) & 1;
  }
  return next;
}

/** The rule that does the same with left and right swapped. */
const mirrorOf = (rule) =>
  [0, 1, 2, 3, 4, 5, 6, 7].reduce(
    (sum, p) => sum | (((rule >> (((p & 1) << 2) | (p & 2) | (p >> 2))) & 1) << p),
    0,
  );

/** The rule that does the same with on and off swapped. */
const complementOf = (rule) =>
  [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, p) => sum | ((1 - ((rule >> (7 - p)) & 1)) << p), 0);

/**
 * Wolfram's classes, by the smallest rule of each family of mirror images and
 * complements: 1 settles to uniform, 2 to stable or repeating structures, 3 to
 * chaos, and 4 to long-lived interacting structures.
 */
const classOf = (rule) => {
  const family = Math.min(rule, mirrorOf(rule), complementOf(rule), mirrorOf(complementOf(rule)));
  if ([0, 8, 32, 40, 128, 136, 160, 168].includes(family)) return 1;
  if ([18, 22, 30, 45, 60, 90, 105, 122, 126, 146, 150].includes(family)) return 3;
  if ([54, 106, 110].includes(family)) return 4;
  return 2;
};

/** A seeded row of `width` cells, each on with probability `density`. */
function randomRow(width, density, seed) {
  let state = seed >>> 0;
  return Uint8Array.from({ length: width }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296 < density ? 1 : 0;
  });
}

// @cell lookup
const lookup = [7, 6, 5, 4, 3, 2, 1, 0].map((pattern) => ({
  neighbourhood: pattern.toString(2).padStart(3, "0").replaceAll("1", "█").replaceAll("0", "·"),
  next: (rule >> pattern) & 1 ? "█" : "·",
  bit: (rule >> pattern) & 1,
}));
lookup

// @cell generations
const _first =
  start === "random"
    ? randomRow(width, density, seed)
    : start === "single"
      ? Uint8Array.from({ length: width }, (_, i) => (i === Math.floor(width / 2) ? 1 : 0))
      : (() => {
          throw new Error('start must be "single" or "random", not ' + JSON.stringify(start));
        })();
const generations = [_first];
for (let step = 1; step < steps; step++) {
  generations.push(advance(generations.at(-1), rule, wrap));
}

// @cell picture
// Runs of live cells become one rectangle each, so even busy rules draw quickly.
const _cell = 3;
const _runs = generations.flatMap((cells, row) => {
  const runs = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] && !cells[i - 1]) runs.push([i, row, 1]);
    else if (cells[i]) runs.at(-1)[2]++;
  }
  return runs;
});

svg`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width * _cell} ${steps * _cell}" width="${width * _cell}" height="${steps * _cell}" role="img" aria-label="Rule ${rule} from a ${start} start" style="max-width:100%;height:auto">
  ${_runs.map(([x, y, length]) => svg`<rect x="${x * _cell}" y="${y * _cell}" width="${length * _cell}" height="${_cell}" fill="${chart.colors.ink}"/>`)}
</svg>`

// @cell stats
// Density and the entropy of three-cell blocks for each step. Entropy near 1 looks random.
const stats = generations.map((cells, step) => {
  const counts = new Array(8).fill(0);
  for (let i = 0; i + 2 < cells.length; i++) counts[(cells[i] << 2) | (cells[i + 1] << 1) | cells[i + 2]]++;
  const total = cells.length - 2;
  const entropy = -counts.reduce((sum, count) => (count ? sum + (count / total) * Math.log2(count / total) : sum), 0) / 3;
  const alive = cells.reduce((sum, cell) => sum + cell, 0);
  return { step, alive, density: Math.round((alive / cells.length) * 1000) / 1000, entropy: Math.round(entropy * 1000) / 1000 };
});

chart.line(stats, { x: "step", y: ["density", "entropy"], title: "Density and block entropy by step" })

// @cell survey
// Every rule from the same random row: where it settles after 200 steps, its period if it repeats, and its class.
const survey = Array.from({ length: 256 }, (_, candidate) => {
  let cells = randomRow(width, density, seed);
  const seen = new Map();
  let period = null;
  for (let step = 0; step < 200; step++) {
    cells = advance(cells, candidate, wrap);
    if (step >= 150) {
      const key = cells.join("");
      if (seen.has(key)) {
        period = step - seen.get(key);
        break;
      }
      seen.set(key, step);
    }
  }
  const alive = cells.reduce((sum, cell) => sum + cell, 0);
  const counts = new Array(8).fill(0);
  for (let i = 0; i + 2 < cells.length; i++) counts[(cells[i] << 2) | (cells[i + 1] << 1) | cells[i + 2]]++;
  const total = cells.length - 2;
  const entropy = -counts.reduce((sum, count) => (count ? sum + (count / total) * Math.log2(count / total) : sum), 0) / 3;
  return {
    rule: candidate,
    class: classOf(candidate),
    period,
    density: Math.round((alive / cells.length) * 1000) / 1000,
    entropy: Math.round(entropy * 1000) / 1000,
    mirror: mirrorOf(candidate),
    complement: complementOf(candidate),
  };
});
survey

// @cell map
chart.scatter(
  survey.map((row) => ({
    density: row.density,
    ...Object.fromEntries([1, 2, 3, 4].map((c) => ["class" + c, row.class === c && row.rule !== rule ? row.entropy : null])),
    selected: row.rule === rule ? row.entropy : null,
  })),
  {
    x: "density",
    y: ["class1", "class2", "class3", "class4", "selected"],
    labels: { class1: "Class 1", class2: "Class 2", class3: "Class 3", class4: "Class 4", selected: "Rule " + rule },
    title: "Where each rule settles: density against block entropy",
  },
)

// @cell summary
const _row = survey[rule];
const _same = survey.filter((row) => row.class === _row.class).length;
const _classes = {
  1: "class 1: every row soon looks the same",
  2: "class 2: it settles into stable or repeating structures",
  3: "class 3: it stays chaotic",
  4: "class 4: localized structures move and collide for a long time",
};

md`## Rule ${rule}

Wolfram placed rule ${rule} in **${_classes[_row.class]}**, with ${_same - 1} other rules.
From the random row it ${_row.period ? html`repeats every <strong>${_row.period}</strong> steps` : "has not repeated after 200 steps"},
with ${Math.round(_row.density * 100)}% of cells on. Its mirror image is rule ${_row.mirror} and
its complement, which swaps on and off, is rule ${_row.complement}. Both behave the same way.`
