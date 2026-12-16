// @cell intro
md`# Orbits

A planet starts one astronomical unit from a sun of one solar mass, moving
sideways. Distances are in AU and time in years, so Earth's circular orbit has a
speed of 2π AU a year and a period of one year.

Drag \`speed\` under **Inputs**. At 1 the orbit is a circle, below 1 it is an
ellipse that dips toward the sun, and from √2 ≈ 1.41 the planet escapes. Switch
\`integrator\` between \`"euler"\`, \`"verlet"\`, and \`"rk4"\`, and raise
\`timestep\`, to see which numerical methods keep the orbit closed.`

// @cell speed
// Starting speed as a multiple of the circular orbit's speed.
const speed = mori.live(0.8, { min: 0.3, max: 1.6, step: 0.02 });

// @cell integrator
// "euler", "verlet", or "rk4".
const integrator = mori.live("verlet");

// @cell timestep
// Years per integration step.
const timestep = mori.live(0.002, { min: 0.0005, max: 0.02, step: 0.0005 });

// @cell setup
const years = 3;
const radius = 1;

// @cell physics
// The sun's gravitational parameter in AU³ per year².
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
}

// @cell orbit
const orbit = integrate(integrator, timestep);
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
})();

// @cell drawing
const _extent = Math.min(12, Math.max(1.6, ...orbit.map(({ x, y }) => Math.max(Math.abs(x), Math.abs(y))))) * 1.1;
const _scale = 220 / _extent;
const _px = (value) => (240 + value * _scale).toFixed(1);
const _py = (value) => (240 - value * _scale).toFixed(1);
const _visible = orbit.filter(({ x, y }) => Math.abs(x) < _extent && Math.abs(y) < _extent);
const _colors = chart.colors;

svg`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" width="480" height="480" role="img" aria-label="Orbit at ${speed} times circular speed" style="max-width:100%;height:auto;font-family:system-ui,sans-serif">
  <circle cx="240" cy="240" r="${_scale * radius}" fill="none" stroke="${_colors.axis}" stroke-dasharray="4 4"/>
  <polyline points="${_visible.map(({ x, y }) => _px(x) + "," + _py(y)).join(" ")}" fill="none" stroke="${_colors.series[1]}" stroke-width="1.6"/>
  <circle cx="240" cy="240" r="9" fill="${_colors.series[2]}"/>
  <circle cx="${_px(radius)}" cy="${_py(0)}" r="5" fill="${_colors.series[0]}"/>
  <circle cx="${_px(nearest.x)}" cy="${_py(nearest.y)}" r="3.5" fill="${_colors.ink}"/>
  <text x="${_px(nearest.x)}" y="${Number(_py(nearest.y)) + 20}" font-size="11" text-anchor="middle" fill="${_colors.muted}">closest ${nearest.distance.toFixed(2)} AU</text>
  <text x="16" y="24" font-size="12" fill="${_colors.muted}">${integrator}, ${timestep} yr steps, ${years} years</text>
  <text x="16" y="464" font-size="11" fill="${_colors.muted}">dashed: circular orbit · green: start · ${_extent.toFixed(1)} AU to the edge</text>
</svg>`

// @cell elements
// Orbital elements from the starting state, by Kepler's laws.
const _v0 = speed * Math.sqrt(GM / radius);
const _energy = (_v0 * _v0) / 2 - GM / radius;
const _momentum = radius * _v0;
const bound = _energy < 0;
const semiMajorAxis = bound ? -GM / (2 * _energy) : null;
const eccentricity = Math.sqrt(Math.max(0, 1 + (2 * _energy * _momentum ** 2) / GM ** 2));
const period = bound ? semiMajorAxis ** 1.5 : null;
const _last = orbit.at(-1);
const _stillBound = _last.velocity ** 2 / 2 - GM / _last.distance < 0;

md`| | Kepler's laws | Simulated |
|---|---|---|
| Bound | ${bound ? "yes" : "no"} | ${_stillBound ? "yes, within " + farthest.distance.toFixed(2) + " AU" : "no, " + _last.distance.toFixed(1) + " AU out"} |
| Eccentricity | ${eccentricity.toFixed(3)} | ${_stillBound ? ((farthest.distance - nearest.distance) / (farthest.distance + nearest.distance)).toFixed(3) : "open orbit"} |
| Closest | ${(bound ? semiMajorAxis * (1 - eccentricity) : radius).toFixed(3)} AU | ${nearest.distance.toFixed(3)} AU |
| Period | ${bound ? period.toFixed(3) + " years" : "none"} | ${measuredPeriod === null ? "over " + years + " years" : measuredPeriod.toFixed(3) + " years"} |`

// @cell drift
// The same orbit with each method, at the current timestep. A perfect method keeps energy constant.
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

html`${chart.line(drift, {
  x: "years",
  y: ["euler", "verlet", "rk4"],
  title: "Energy drift, percent of the starting energy",
})}${chart.line(drift, {
  x: "years",
  y: ["verlet", "rk4"],
  title: "Verlet and RK4 only",
  height: 220,
})}`

// @cell areas
// Kepler's second law: a line from the sun sweeps equal areas in equal times.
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

chart.bar(areas, { x: "slice", y: "area", title: "Area swept in each 24th of the run, AU²" })

// @cell trajectory
orbit
