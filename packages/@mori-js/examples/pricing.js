// @cell intro
md`# Subscription pricing

A software subscription with three plans, forecast month by month. The source
parameters fix the plan of record: the horizon, the signup rate, and the costs.
The live bindings hold the assumptions people argue about: churn, annual billing,
the market scenario, and the plans themselves. Change one under **Inputs** and
every table, chart, and summary below follows.`

// @cell months
const months = 36;

// @cell growth
// New signups each month, as a share of current customers.
const growth = 0.06;

// @cell startingCustomers
const startingCustomers = 1200;

// @cell costs
// Serving cost per customer each month, fixed monthly costs, and the cost of winning one customer.
const costPerCustomer = 4.5;
const fixedCosts = 38000;
const acquisitionCost = 140;

// @cell churn
// Share of monthly customers who cancel each month.
const churn = mori.live(0.03, { min: 0, max: 0.12, step: 0.0025 });

// @cell annualBilling
// Annual billing trades a 15% discount for half the churn on the customers who take it.
const annualBilling = mori.live(true);

// @cell scenario
// "base", "downturn", or "breakout".
const scenario = mori.live("base");

// @cell plans
// Price per month and share of new customers for each plan.
const plans = mori.live([
  { "name": "Starter", "price": 12, "mix": 0.55 },
  { "name": "Team", "price": 39, "mix": 0.35 },
  { "name": "Scale", "price": 119, "mix": 0.1 },
]);

// @cell outlook
const _outlooks = {
  base: { growth: 1, churn: 1 },
  downturn: { growth: 0.55, churn: 1.5 },
  breakout: { growth: 1.6, churn: 0.8 },
};
if (!(scenario in _outlooks)) {
  throw new Error('scenario must be "base", "downturn", or "breakout", not ' + JSON.stringify(scenario));
}
const outlook = _outlooks[scenario];

// @cell pricing
// With annual billing on, two in five customers pay a year up front.
const _annualShare = annualBilling ? 0.4 : 0;
const _totalMix = plans.reduce((sum, plan) => sum + plan.mix, 0);
const pricing = plans.map((plan) => ({
  plan: plan.name,
  listPrice: plan.price,
  share: Math.round((plan.mix / _totalMix) * 1000) / 1000,
  effectivePrice: Math.round(plan.price * (1 - 0.15 * _annualShare) * 100) / 100,
  monthlyChurn: Math.round(churn * outlook.churn * (1 - 0.5 * _annualShare) * 10000) / 10000,
}));
pricing

// @cell economics
const arpu = pricing.reduce((sum, row) => sum + row.share * row.effectivePrice, 0);
const effectiveChurn = pricing.reduce((sum, row) => sum + row.share * row.monthlyChurn, 0);
const lifetimeValue = effectiveChurn > 0 ? ((arpu - costPerCustomer) / effectiveChurn) : Infinity;
const paybackMonths = acquisitionCost / (arpu - costPerCustomer);

md`| Measure | Value |
|---|---|
| Revenue per customer each month | $${arpu.toFixed(2)} |
| Monthly churn after billing mix | ${(effectiveChurn * 100).toFixed(2)}% |
| Lifetime value | ${Number.isFinite(lifetimeValue) ? "$" + Math.round(lifetimeValue).toLocaleString("en-US") : "unbounded"} |
| Lifetime value per acquisition dollar | ${(lifetimeValue / acquisitionCost).toFixed(1)}× |
| Months to pay back acquisition | ${paybackMonths.toFixed(1)} |`

// @cell forecast
const forecast = [];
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
forecast

// @cell trend
chart.line(forecast, {
  x: "month",
  y: ["mrr", "costs"],
  labels: { mrr: "Recurring revenue", costs: "Costs" },
  title: "Monthly recurring revenue and costs, USD",
})

// @cell profitChart
chart.bar(forecast, { x: "month", y: "profit", title: "Monthly profit, USD" })

// @cell cohorts
// One row per signup cohort and month: how many of the cohort still pay.
const cohorts = [];
for (const { month: joined, signups } of forecast) {
  for (let month = joined; month <= months; month++) {
    const active = Math.round(signups * (1 - effectiveChurn) ** (month - joined));
    cohorts.push({ cohort: joined, month, age: month - joined, active, revenue: Math.round(active * arpu) });
  }
}
cohorts

// @cell simulations
// 2,000 futures with growth and churn each off by up to a fifth, drawn from a fixed seed.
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
simulations

// @cell spread
chart.scatter(simulations.slice(0, 600), {
  x: "churn",
  y: "finalMrr",
  title: "Final recurring revenue against monthly churn, 600 of the futures",
})

// @cell summary
const _sorted = simulations.map((row) => row.finalMrr).sort((a, b) => a - b);
const _quantile = (q) => _sorted[Math.floor(q * (_sorted.length - 1))];
const _breaking = simulations.filter((row) => row.breakEven !== null).length / simulations.length;
const _plan = forecast.find((row) => row.profit > 0);
const _last = forecast.at(-1);

md`## Summary

With **${(growth * outlook.growth * 100).toFixed(1)}%** new signups a month and **${(effectiveChurn * 100).toFixed(1)}%**
churn in the **${scenario}** scenario, the plan of record ends month ${months} with
**${_last.customers.toLocaleString("en-US")}** customers and **$${_last.mrr.toLocaleString("en-US")}**
of monthly recurring revenue. ${_plan ? html`It turns a monthly profit in month <strong>${_plan.month}</strong>.` : "It never turns a monthly profit."}

Across the simulated futures, final revenue runs from **$${_quantile(0.1).toLocaleString("en-US")}**
at the 10th percentile to **$${_quantile(0.9).toLocaleString("en-US")}** at the 90th, and
${Math.round(_breaking * 100)}% of them turn a profit within the horizon.`
