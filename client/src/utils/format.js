const whole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

/** ₹1,828, or ₹1,828.50 when there are paise to show. */
export function formatFare(value) {
  const amount = Number(value);
  return (Math.round(amount * 100) % 100 ? exact : whole).format(amount);
}

/** 3.4 km for short trips, 81 km for longer ones. */
export function formatDistance(km) {
  const value = Number(km);
  return (value < 10 ? Number(value.toFixed(1)) : Math.round(value)) + " km";
}

/** 45 min, 2 hr, 1 hr 19 min. */
export function formatMinutes(minutes) {
  const total = Math.max(1, Math.round(Number(minutes)));
  const hours = Math.floor(total / 60);
  return [hours && hours + " hr", total % 60 && (total % 60) + " min"].filter(Boolean).join(" ");
}
