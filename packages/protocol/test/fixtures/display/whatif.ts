/**
 * Prototype 10-20's what-if for the Ridgeline 2P at Columbus (every name and number invented): a transfer from Reno
 * and a promotion uplift, stock by week as a running balance, and three transfer sizes as options. At the defaults the
 * lowest point is 780 units, freight $3,100 and Reno keeps 5.2 weeks of cover, as the prototype's fallback says.
 */
export const WHATIF = {
  inputs: [
    { id: "qty", label: "Transfer from Reno", type: "number", min: 0, max: 2000, step: 100, default: 1200, unit: "units" },
    { id: "uplift", label: "Promotion uplift", type: "number", min: 0, max: 40, step: 5, default: 10, format: "percent" },
  ],
  outputs: [
    { id: "low", label: "Lowest point", expr: "series_min", unit: "units", format: "integer", flag: { when: "low == 0", text: "Out of stock before the order lands", tone: "bad" } },
    { id: "freight", label: "Freight", expr: "if(qty == 0, 0, 1300 + 1.5 * qty)", format: "currency", unit: "USD" },
    { id: "reno", label: "Reno cover", expr: "(3400 - qty) / 420", unit: "weeks", digits: 1, flag: { when: "reno < 4", text: "Below Reno's 4-week floor", tone: "warn" } },
  ],
  series: {
    label: "Units on hand",
    x_label: "Week ending",
    x: ["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27", "2027-01-03"],
    columns: { demand: [800, 800, 800, 654.5, 430], promo: [0, 1, 1, 1, 0], po: [0, 0, 0, 3600, 0], transfer: [0, 1, 0, 0, 0] },
    start: "2140",
    y: "max(0, prev + transfer * qty + po - round(demand * (1 + uplift / 100 * promo)))",
    unit: "units",
    format: "integer",
    rules: [{ y: 1500, label: "Safety stock", tone: "warn" }],
  },
  options: [
    { id: "none", name: "Wait for the PO", values: { qty: 0 } },
    { id: "small", name: "Transfer 800", values: { qty: 800 } },
    { id: "rec", name: "Transfer 1,200", title: "The transfer I recommend", values: { qty: 1200 } },
  ],
};
