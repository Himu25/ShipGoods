// Business rules shared by the app and the inbound voice agent. Read at call
// time so an env change only needs a restart, never a code change.
function envNumber(key, fallback) {
  const raw = process.env[key];
  const n = Number(raw);
  return raw != null && raw !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** How long a request waits for a driver to accept. */
export const offerWindowSeconds = () => envNumber("OFFER_WINDOW_SECONDS", 300);
/** Once the driver has arrived, the customer has this long to respond. */
export const pickupWaitSeconds = () => envNumber("PICKUP_WAIT_SECONDS", 300);
/** Charged only after that wait; cancelling any earlier is free. */
export const cancellationFee = () => envNumber("CANCELLATION_FEE_RUPEES", 50);
/** Furthest a pickup may move from where it was originally booked. */
export const pickupChangeMaxMeters = () => envNumber("PICKUP_CHANGE_MAX_METERS", 2000);
/** Demo driver: metres per second, and how long it stays at the pickup. */
export const demoDriverSpeed = () => envNumber("DEMO_DRIVER_SPEED_MPS", 15);
export const demoDriverWaitSeconds = () => envNumber("DEMO_DRIVER_WAIT_SECONDS", 120);
/** Support calls allowed per booking, to keep call costs bounded. */
export const callsPerBooking = () => envNumber("VOICE_CALLS_PER_BOOKING", 3);

/** The support line is open from acceptance until the goods are collected. */
export const CALLABLE_STATUSES = ["accepted", "arrived"];

/** Rough limits by vehicle type, used when the fleet admin hasn't set one. */
const DEFAULT_CAPACITY_KG = { motorcycle: 20, car: 200, truck: 750 };
export function capacityKg(vehicleType, vehicle) {
  return vehicle?.capacityKg || DEFAULT_CAPACITY_KG[vehicleType] || null;
}
