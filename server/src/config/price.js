// What a trip costs, in rupees. Checked against published fares in December 2026:
// - motorcycle: Porter Lucknow, 48 with the first km included; Rapido parcel is
//   reported at about 8-15 per km.
// - car: app cabs are reported at 60-85 for the first 1.5-2 km, then 16-22 per km;
//   Delhi's notified taxi fare is also 17 per km.
// - truck: Porter Lucknow, Tata Ace from 232; reported per-km rates run from 14 to 29.
// - bus: 12-seater tempo traveller hire, 25 per km. Nobody publishes a short-trip
//   minimum, so the base is our own estimate.
export const FARES = {
  motorcycle: { base: 48, includedKm: 1, perKm: 10 },
  car: { base: 60, includedKm: 2, perKm: 17 },
  truck: { base: 232, includedKm: 1, perKm: 20 },
  bus: { base: 500, includedKm: 5, perKm: 25 },
};

/** The fare for the distance alone, before any surcharge. */
export const distanceFare = (vehicleType, km) => {
  const { base, includedKm, perKm } = FARES[vehicleType];
  return base + perKm * Math.max(0, km - includedKm);
};

export const SURCHARGES = {
  night: 0.25, // 11 PM to 5 AM, as in the notified taxi and auto fares
  rain: 0.1,
  longDistance: 0.2, // over 100 km the vehicle usually returns empty
};
