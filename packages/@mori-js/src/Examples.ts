/**
 * Writes example notebooks that show reactive JavaScript with live inputs.
 *
 * `pricing.js` forecasts a subscription business from source parameters and live
 * bindings for churn, billing, scenario, and plans, with a cohort table and 2,000
 * simulated futures. `orbits.js` integrates a planet's orbit with three numerical
 * methods and draws it, and `automata.js` explores the 256 elementary cellular
 * automata. Each has record tables for the table viewer and charts that follow its
 * inputs.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Protocol from "@mori/core/Protocol";
import * as Format from "./Format.ts";

type Example = ReadonlyArray<readonly [name: string, code: string]>;

const pricing: Example = [
  [
    "intro",
    `md\`# Subscription pricing

A software subscription with three plans, forecast month by month. The source
parameters fix the plan of record: the horizon, the signup rate, and the costs.
The live bindings hold the assumptions people argue about: churn, annual billing,
the market scenario, and the plans themselves. Change one under **Inputs** and
every table, chart, and summary below follows.\``,
  ],
  ["months", `const months = 36;`],
  [
    "growth",
    `// New signups each month, as a share of current customers.
const growth = 0.06;`,
  ],
  ["startingCustomers", `const startingCustomers = 1200;`],
  [
    "costs",
    `// Serving cost per customer each month, fixed monthly costs, and the cost of winning one customer.
const costPerCustomer = 4.5;
const fixedCosts = 38000;
const acquisitionCost = 140;`,
  ],
  [
    "churn",
    `// Share of monthly customers who cancel each month.
const churn = mori.live(0.03, { min: 0, max: 0.12, step: 0.0025 });`,
  ],
  [
    "annualBilling",
    `// Annual billing trades a 15% discount for half the churn on the customers who take it.
const annualBilling = mori.live(true);`,
  ],
  [
    "scenario",
    `// "base", "downturn", or "breakout".
const scenario = mori.live("base");`,
  ],
  [
    "plans",
    `// Price per month and share of new customers for each plan.
const plans = mori.live([
  { "name": "Starter", "price": 12, "mix": 0.55 },
  { "name": "Team", "price": 39, "mix": 0.35 },
  { "name": "Scale", "price": 119, "mix": 0.1 },
]);`,
  ],
  [
    "outlook",
    `const _outlooks = {
  base: { growth: 1, churn: 1 },
  downturn: { growth: 0.55, churn: 1.5 },
  breakout: { growth: 1.6, churn: 0.8 },
};
if (!(scenario in _outlooks)) {
  throw new Error('scenario must be "base", "downturn", or "breakout", not ' + JSON.stringify(scenario));
}
const outlook = _outlooks[scenario];`,
  ],
  [
    "pricing",
    `// With annual billing on, two in five customers pay a year up front.
const _annualShare = annualBilling ? 0.4 : 0;
const _totalMix = plans.reduce((sum, plan) => sum + plan.mix, 0);
const pricing = plans.map((plan) => ({
  plan: plan.name,
  listPrice: plan.price,
  share: Math.round((plan.mix / _totalMix) * 1000) / 1000,
  effectivePrice: Math.round(plan.price * (1 - 0.15 * _annualShare) * 100) / 100,
  monthlyChurn: Math.round(churn * outlook.churn * (1 - 0.5 * _annualShare) * 10000) / 10000,
}));
pricing`,
  ],
  [
    "economics",
    `const arpu = pricing.reduce((sum, row) => sum + row.share * row.effectivePrice, 0);
const effectiveChurn = pricing.reduce((sum, row) => sum + row.share * row.monthlyChurn, 0);
const lifetimeValue = effectiveChurn > 0 ? ((arpu - costPerCustomer) / effectiveChurn) : Infinity;
const paybackMonths = acquisitionCost / (arpu - costPerCustomer);

md\`| Measure | Value |
|---|---|
| Revenue per customer each month | $\${arpu.toFixed(2)} |
| Monthly churn after billing mix | \${(effectiveChurn * 100).toFixed(2)}% |
| Lifetime value | \${Number.isFinite(lifetimeValue) ? "$" + Math.round(lifetimeValue).toLocaleString("en-US") : "unbounded"} |
| Lifetime value per acquisition dollar | \${(lifetimeValue / acquisitionCost).toFixed(1)}× |
| Months to pay back acquisition | \${paybackMonths.toFixed(1)} |\``,
  ],
  [
    "forecast",
    `const forecast = [];
let _customers = startingCustomers;
let _cash = 0;

for (let month = 1; month <= months; month++) {
  const signups = Math.round(_customers * growth * outlook.growth);
  const churned = Math.round(_customers * effectiveChurn);
  _customers += signups - churned;
  const mrr = Math.round(_customers * arpu);
  const costs = Math.round(fixedCosts + _customers * costPerCustomer + signups * acquisitionCost);
  _cash += mrr - costs;
  forecast.push({ month, customers: _customers, signups, churned, mrr, costs, profit: mrr - costs, cash: _cash });
}
forecast`,
  ],
  [
    "trend",
    `chart.line(forecast, {
  x: "month",
  y: ["mrr", "costs"],
  labels: { mrr: "Recurring revenue", costs: "Costs" },
  title: "Monthly recurring revenue and costs, USD",
})`,
  ],
  [
    "profitChart",
    `chart.bar(forecast, { x: "month", y: "profit", title: "Monthly profit, USD" })`,
  ],
  [
    "cohorts",
    `// One row per signup cohort and month: how many of the cohort still pay.
const cohorts = [];
for (const { month: joined, signups } of forecast) {
  for (let month = joined; month <= months; month++) {
    const active = Math.round(signups * (1 - effectiveChurn) ** (month - joined));
    cohorts.push({ cohort: joined, month, age: month - joined, active, revenue: Math.round(active * arpu) });
  }
}
cohorts`,
  ],
  [
    "simulations",
    `// 2,000 futures with growth and churn each off by up to a fifth, drawn from a fixed seed.
let _seed = 20250101;
const _random = () => {
  _seed = (_seed + 0x6d2b79f5) | 0;
  let t = Math.imul(_seed ^ (_seed >>> 15), 1 | _seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const _normal = () => Math.sqrt(-2 * Math.log(1 - _random())) * Math.cos(2 * Math.PI * _random());

const simulations = Array.from({ length: 2000 }, (_, run) => {
  const g = Math.max(0, growth * outlook.growth * (1 + 0.2 * _normal()));
  const c = Math.max(0, effectiveChurn * (1 + 0.2 * _normal()));
  let customers = startingCustomers;
  let cash = 0;
  let lowest = 0;
  let breakEven = null;
  for (let month = 1; month <= months; month++) {
    const signups = customers * g;
    customers += signups - customers * c;
    const profit = customers * (arpu - costPerCustomer) - fixedCosts - signups * acquisitionCost;
    cash += profit;
    lowest = Math.min(lowest, cash);
    if (breakEven === null && profit > 0) breakEven = month;
  }
  return {
    run: run + 1,
    growth: Math.round(g * 10000) / 10000,
    churn: Math.round(c * 10000) / 10000,
    finalMrr: Math.round(customers * arpu),
    breakEven,
    lowestCash: Math.round(lowest),
  };
});
simulations`,
  ],
  [
    "spread",
    `chart.scatter(simulations.slice(0, 600), {
  x: "churn",
  y: "finalMrr",
  title: "Final recurring revenue against monthly churn, 600 of the futures",
})`,
  ],
  [
    "summary",
    `const _sorted = simulations.map((row) => row.finalMrr).sort((a, b) => a - b);
const _quantile = (q) => _sorted[Math.floor(q * (_sorted.length - 1))];
const _breaking = simulations.filter((row) => row.breakEven !== null).length / simulations.length;
const _plan = forecast.find((row) => row.profit > 0);
const _last = forecast.at(-1);

md\`## Summary

With **\${(growth * outlook.growth * 100).toFixed(1)}%** new signups a month and **\${(effectiveChurn * 100).toFixed(1)}%**
churn in the **\${scenario}** scenario, the plan of record ends month \${months} with
**\${_last.customers.toLocaleString("en-US")}** customers and **$\${_last.mrr.toLocaleString("en-US")}**
of monthly recurring revenue. \${_plan ? html\`It turns a monthly profit in month <strong>\${_plan.month}</strong>.\` : "It never turns a monthly profit."}

Across the simulated futures, final revenue runs from **$\${_quantile(0.1).toLocaleString("en-US")}**
at the 10th percentile to **$\${_quantile(0.9).toLocaleString("en-US")}** at the 90th, and
\${Math.round(_breaking * 100)}% of them turn a profit within the horizon.\``,
  ],
];

const orbits: Example = [
  [
    "intro",
    `md\`# Orbits

A planet starts one astronomical unit from a sun of one solar mass, moving
sideways. Distances are in AU and time in years, so Earth's circular orbit has a
speed of 2π AU a year and a period of one year.

Drag \\\`speed\\\` under **Inputs**. At 1 the orbit is a circle, below 1 it is an
ellipse that dips toward the sun, and from √2 ≈ 1.41 the planet escapes. Switch
\\\`integrator\\\` between \\\`"euler"\\\`, \\\`"verlet"\\\`, and \\\`"rk4"\\\`, and raise
\\\`timestep\\\`, to see which numerical methods keep the orbit closed.\``,
  ],
  [
    "speed",
    `// Starting speed as a multiple of the circular orbit's speed.
const speed = mori.live(0.8, { min: 0.3, max: 1.6, step: 0.02 });`,
  ],
  [
    "integrator",
    `// "euler", "verlet", or "rk4".
const integrator = mori.live("verlet");`,
  ],
  [
    "timestep",
    `// Years per integration step.
const timestep = mori.live(0.002, { min: 0.0005, max: 0.02, step: 0.0005 });`,
  ],
  [
    "setup",
    `const years = 3;
const radius = 1;`,
  ],
  [
    "physics",
    `// The sun's gravitational parameter in AU³ per year².
const GM = 4 * Math.PI ** 2;

const accelerate = (x, y) => {
  const r3 = Math.hypot(x, y) ** 3;
  return [(-GM * x) / r3, (-GM * y) / r3];
};

const steppers = {
  euler: ([x, y, vx, vy], dt) => {
    const [ax, ay] = accelerate(x, y);
    return [x + vx * dt, y + vy * dt, vx + ax * dt, vy + ay * dt];
  },
  verlet: ([x, y, vx, vy], dt) => {
    const [ax, ay] = accelerate(x, y);
    const hx = vx + (ax * dt) / 2;
    const hy = vy + (ay * dt) / 2;
    const nx = x + hx * dt;
    const ny = y + hy * dt;
    const [bx, by] = accelerate(nx, ny);
    return [nx, ny, hx + (bx * dt) / 2, hy + (by * dt) / 2];
  },
  rk4: (state, dt) => {
    const derive = ([x, y, vx, vy]) => [vx, vy, ...accelerate(x, y)];
    const add = (s, k, h) => s.map((value, i) => value + k[i] * h);
    const k1 = derive(state);
    const k2 = derive(add(state, k1, dt / 2));
    const k3 = derive(add(state, k2, dt / 2));
    const k4 = derive(add(state, k3, dt));
    return state.map((value, i) => value + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
  },
};

// Specific orbital energy: negative while the planet is bound.
const energyOf = ([x, y, vx, vy]) => (vx * vx + vy * vy) / 2 - GM / Math.hypot(x, y);

/** Integrates from the start state and keeps about 1,500 samples. */
function integrate(method, dt) {
  const step = steppers[method];
  if (step === undefined) {
    throw new Error('integrator must be "euler", "verlet", or "rk4", not ' + JSON.stringify(method));
  }
  const total = Math.round(years / dt);
  const every = Math.max(1, Math.floor(total / 1500));
  let state = [radius, 0, 0, speed * Math.sqrt(GM / radius)];
  const start = energyOf(state);
  const samples = [];
  for (let n = 0; n <= total; n++) {
    if (n % every === 0) {
      const [x, y, vx, vy] = state;
      samples.push({
        years: Math.round(n * dt * 10000) / 10000,
        x,
        y,
        distance: Math.hypot(x, y),
        velocity: Math.hypot(vx, vy),
        energyDrift: (energyOf(state) - start) / Math.abs(start),
      });
    }
    state = step(state, dt);
    if (Math.hypot(state[0], state[1]) < 0.01) break;
  }
  return samples;
}`,
  ],
  [
    "orbit",
    `const orbit = integrate(integrator, timestep);
const nearest = orbit.reduce((best, point) => (point.distance < best.distance ? point : best));
const farthest = orbit.reduce((best, point) => (point.distance > best.distance ? point : best));

// The first time the planet has swept a full turn around the sun, if it does within the run.
const measuredPeriod = (() => {
  let turned = 0;
  for (let i = 1; i < orbit.length; i++) {
    let delta = Math.atan2(orbit[i].y, orbit[i].x) - Math.atan2(orbit[i - 1].y, orbit[i - 1].x);
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    turned += delta;
    if (turned >= 2 * Math.PI) return orbit[i].years;
  }
  return null;
})();`,
  ],
  [
    "drawing",
    `const _extent = Math.min(12, Math.max(1.6, ...orbit.map(({ x, y }) => Math.max(Math.abs(x), Math.abs(y))))) * 1.1;
const _scale = 220 / _extent;
const _px = (value) => (240 + value * _scale).toFixed(1);
const _py = (value) => (240 - value * _scale).toFixed(1);
const _visible = orbit.filter(({ x, y }) => Math.abs(x) < _extent && Math.abs(y) < _extent);
const _colors = chart.colors;

svg\`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" width="480" height="480" role="img" aria-label="Orbit at \${speed} times circular speed" style="max-width:100%;height:auto;font-family:system-ui,sans-serif">
  <circle cx="240" cy="240" r="\${_scale * radius}" fill="none" stroke="\${_colors.axis}" stroke-dasharray="4 4"/>
  <polyline points="\${_visible.map(({ x, y }) => _px(x) + "," + _py(y)).join(" ")}" fill="none" stroke="\${_colors.series[1]}" stroke-width="1.6"/>
  <circle cx="240" cy="240" r="9" fill="\${_colors.series[2]}"/>
  <circle cx="\${_px(radius)}" cy="\${_py(0)}" r="5" fill="\${_colors.series[0]}"/>
  <circle cx="\${_px(nearest.x)}" cy="\${_py(nearest.y)}" r="3.5" fill="\${_colors.ink}"/>
  <text x="\${_px(nearest.x)}" y="\${Number(_py(nearest.y)) + 20}" font-size="11" text-anchor="middle" fill="\${_colors.muted}">closest \${nearest.distance.toFixed(2)} AU</text>
  <text x="16" y="24" font-size="12" fill="\${_colors.muted}">\${integrator}, \${timestep} yr steps, \${years} years</text>
  <text x="16" y="464" font-size="11" fill="\${_colors.muted}">dashed: circular orbit · green: start · \${_extent.toFixed(1)} AU to the edge</text>
</svg>\``,
  ],
  [
    "elements",
    `// Orbital elements from the starting state, by Kepler's laws.
const _v0 = speed * Math.sqrt(GM / radius);
const _energy = (_v0 * _v0) / 2 - GM / radius;
const _momentum = radius * _v0;
const bound = _energy < 0;
const semiMajorAxis = bound ? -GM / (2 * _energy) : null;
const eccentricity = Math.sqrt(Math.max(0, 1 + (2 * _energy * _momentum ** 2) / GM ** 2));
const period = bound ? semiMajorAxis ** 1.5 : null;
const _last = orbit.at(-1);
const _stillBound = _last.velocity ** 2 / 2 - GM / _last.distance < 0;

md\`| | Kepler's laws | Simulated |
|---|---|---|
| Bound | \${bound ? "yes" : "no"} | \${_stillBound ? "yes, within " + farthest.distance.toFixed(2) + " AU" : "no, " + _last.distance.toFixed(1) + " AU out"} |
| Eccentricity | \${eccentricity.toFixed(3)} | \${_stillBound ? ((farthest.distance - nearest.distance) / (farthest.distance + nearest.distance)).toFixed(3) : "open orbit"} |
| Closest | \${(bound ? semiMajorAxis * (1 - eccentricity) : radius).toFixed(3)} AU | \${nearest.distance.toFixed(3)} AU |
| Period | \${bound ? period.toFixed(3) + " years" : "none"} | \${measuredPeriod === null ? "over " + years + " years" : measuredPeriod.toFixed(3) + " years"} |\``,
  ],
  [
    "drift",
    `// The same orbit with each method, at the current timestep. A perfect method keeps energy constant.
// Euler's error grows so fast that the second chart leaves it out.
const drift = (() => {
  const runs = Object.keys(steppers).map((method) => integrate(method, timestep));
  return runs[0].map((sample, index) => ({
    years: sample.years,
    euler: Math.round(runs[0][index].energyDrift * 1e6) / 1e4,
    verlet: Math.round((runs[1][index]?.energyDrift ?? NaN) * 1e6) / 1e4,
    rk4: Math.round((runs[2][index]?.energyDrift ?? NaN) * 1e6) / 1e4,
  }));
})();

html\`\${chart.line(drift, {
  x: "years",
  y: ["euler", "verlet", "rk4"],
  title: "Energy drift, percent of the starting energy",
})}\${chart.line(drift, {
  x: "years",
  y: ["verlet", "rk4"],
  title: "Verlet and RK4 only",
  height: 220,
})}\``,
  ],
  [
    "areas",
    `// Kepler's second law: a line from the sun sweeps equal areas in equal times.
const areas = (() => {
  const slices = 24;
  const size = Math.floor(orbit.length / slices);
  return Array.from({ length: slices }, (_, slice) => {
    let area = 0;
    for (let i = slice * size; i < (slice + 1) * size && i + 1 < orbit.length; i++) {
      area += Math.abs(orbit[i].x * orbit[i + 1].y - orbit[i + 1].x * orbit[i].y) / 2;
    }
    return { slice: slice + 1, area: Math.round(area * 10000) / 10000 };
  });
})();

chart.bar(areas, { x: "slice", y: "area", title: "Area swept in each 24th of the run, AU²" })`,
  ],
  ["trajectory", `orbit`],
];

const automata: Example = [
  [
    "intro",
    `md\`# Elementary cellular automata

A row of cells, each on or off. At every step a cell looks at itself and its two
neighbours, eight possible patterns in all, and the **rule** says which patterns
turn it on. The rule's number spells those eight answers in binary, so 256 rules
cover every possibility. A few lines of logic give rise to stripes, triangles,
chaos, and, in rule 110, structures that can compute anything.

Drag \\\`rule\\\` under **Inputs**, switch \\\`start\\\` between \\\`"single"\\\` and
\\\`"random"\\\`, or turn \\\`wrap\\\` off to make the edges dead.\``,
  ],
  ["rule", `const rule = mori.live(110, { min: 0, max: 255, step: 1 });`],
  [
    "start",
    `// "single" starts from one live cell in the middle, "random" from a seeded mix.
const start = mori.live("single");`,
  ],
  [
    "wrap",
    `// Whether the row wraps around, so the edges are neighbours.
const wrap = mori.live(true);`,
  ],
  [
    "size",
    `const width = 221;
const steps = 110;
const density = 0.5;
const seed = 7;`,
  ],
  [
    "engine",
    `/** The next row of \`cells\` under \`rule\`. */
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

/** A seeded row of \`width\` cells, each on with probability \`density\`. */
function randomRow(width, density, seed) {
  let state = seed >>> 0;
  return Uint8Array.from({ length: width }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296 < density ? 1 : 0;
  });
}`,
  ],
  [
    "lookup",
    `const lookup = [7, 6, 5, 4, 3, 2, 1, 0].map((pattern) => ({
  neighbourhood: pattern.toString(2).padStart(3, "0").replaceAll("1", "█").replaceAll("0", "·"),
  next: (rule >> pattern) & 1 ? "█" : "·",
  bit: (rule >> pattern) & 1,
}));
lookup`,
  ],
  [
    "generations",
    `const _first =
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
}`,
  ],
  [
    "picture",
    `// Runs of live cells become one rectangle each, so even busy rules draw quickly.
const _cell = 3;
const _runs = generations.flatMap((cells, row) => {
  const runs = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] && !cells[i - 1]) runs.push([i, row, 1]);
    else if (cells[i]) runs.at(-1)[2]++;
  }
  return runs;
});

svg\`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \${width * _cell} \${steps * _cell}" width="\${width * _cell}" height="\${steps * _cell}" role="img" aria-label="Rule \${rule} from a \${start} start" style="max-width:100%;height:auto">
  \${_runs.map(([x, y, length]) => svg\`<rect x="\${x * _cell}" y="\${y * _cell}" width="\${length * _cell}" height="\${_cell}" fill="\${chart.colors.ink}"/>\`)}
</svg>\``,
  ],
  [
    "stats",
    `// Density and the entropy of three-cell blocks for each step. Entropy near 1 looks random.
const stats = generations.map((cells, step) => {
  const counts = new Array(8).fill(0);
  for (let i = 0; i + 2 < cells.length; i++) counts[(cells[i] << 2) | (cells[i + 1] << 1) | cells[i + 2]]++;
  const total = cells.length - 2;
  const entropy = -counts.reduce((sum, count) => (count ? sum + (count / total) * Math.log2(count / total) : sum), 0) / 3;
  const alive = cells.reduce((sum, cell) => sum + cell, 0);
  return { step, alive, density: Math.round((alive / cells.length) * 1000) / 1000, entropy: Math.round(entropy * 1000) / 1000 };
});

chart.line(stats, { x: "step", y: ["density", "entropy"], title: "Density and block entropy by step" })`,
  ],
  [
    "survey",
    `// Every rule from the same random row: where it settles after 200 steps, its period if it repeats, and its class.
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
survey`,
  ],
  [
    "map",
    `chart.scatter(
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
)`,
  ],
  [
    "summary",
    `const _row = survey[rule];
const _same = survey.filter((row) => row.class === _row.class).length;
const _classes = {
  1: "class 1: every row soon looks the same",
  2: "class 2: it settles into stable or repeating structures",
  3: "class 3: it stays chaotic",
  4: "class 4: localized structures move and collide for a long time",
};

md\`## Rule \${rule}

Wolfram placed rule \${rule} in **\${_classes[_row.class]}**, with \${_same - 1} other rules.
From the random row it \${_row.period ? html\`repeats every <strong>\${_row.period}</strong> steps\` : "has not repeated after 200 steps"},
with \${Math.round(_row.density * 100)}% of cells on. Its mirror image is rule \${_row.mirror} and
its complement, which swaps on and off, is rule \${_row.complement}. Both behave the same way.\``,
  ],
];

const examples = {
  "pricing.js": pricing,
  "orbits.js": orbits,
  "automata.js": automata,
};

/**
 * Writes the example notebooks into `directory`, creating it if needed, and returns their paths.
 *
 * Fails without writing over a file that already exists.
 */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  await NodeFs.mkdir(directory, { recursive: true });
  const written: Array<string> = [];

  for (const [file, cells] of Object.entries(examples)) {
    const path = NodePath.join(directory, file);
    const text = Format.format({
      cells: cells.map(([name, code]) => ({
        id: Protocol.Schemas.CellId.make(name),
        name,
        code,
      })),
      appConfig: {},
    });

    await NodeFs.writeFile(path, text, { flag: "wx" });
    written.push(path);
  }

  return written;
}
