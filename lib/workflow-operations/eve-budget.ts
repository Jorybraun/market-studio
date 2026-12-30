const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

// The journal total alone cannot distinguish reported costs from reservations.
export function modelBudgetSummary(accountedMicros: number) {
  return `${dollars.format(accountedMicros / 1e6)} counted against the model budget, including any unpriced reservations`;
}
