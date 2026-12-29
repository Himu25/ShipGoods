// The trip a driver is on right now, cached in Redis so each GPS tick can be
// checked against the pickup without a Mongo query.
import Booking from "../models/Booking.js";
import { haversineMeters, pickupLatLng } from "./geo.js";

export const ARRIVE_METERS = 30;

const tripKey = (driverId) => `driverActiveTrip:${driverId}`;
const riderKey = (driverId) => `driverAssignedToUser:${driverId}`;

export async function cacheActiveTrip(redis, { driverId, userId, bookingId, pickupLat, pickupLng }) {
  if (!driverId || !userId || !bookingId) return;
  await redis.set(
    tripKey(driverId),
    JSON.stringify({ userId: String(userId), bookingId: String(bookingId), pickupLat, pickupLng })
  );
}

export async function clearActiveTrip(redis, driverId) {
  if (!driverId) return;
  // Also drop the driver->rider routing key. Without this, a driver who
  // goes on to a new (or no) trip keeps pushing live location updates to
  // the rider from the just-finished trip.
  await redis.del(tripKey(driverId), riderKey(driverId));
}

/** Moves the cached pickup, but only while the driver is on this booking. */
export async function moveActiveTripPickup(redis, { driverId, bookingId, lat, lng }) {
  const raw = driverId && (await redis.get(tripKey(driverId)));
  if (!raw) return;
  const trip = JSON.parse(raw);
  if (trip.bookingId !== String(bookingId)) return;
  await cacheActiveTrip(redis, { ...trip, driverId, pickupLat: lat, pickupLng: lng });
}

async function loadActiveTrip(redis, driverId, userId) {
  const cached = await redis.get(tripKey(driverId));
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch {
      /* fall through to the saved booking */
    }
  }
  const booking = await Booking.findOne({ driverId, userId, status: { $in: ["accepted", "arrived"] } })
    .sort({ updatedAt: -1 })
    .lean();
  const pickup = pickupLatLng(booking?.src);
  if (!pickup) return null;
  const trip = {
    userId: String(booking.userId),
    bookingId: String(booking._id),
    pickupLat: pickup.lat,
    pickupLng: pickup.lng,
  };
  await cacheActiveTrip(redis, { driverId, ...trip });
  return trip;
}

/** Marks the booking "arrived" once the driver is within ARRIVE_METERS of
 * the pickup, and tells both apps. */
export async function detectArrival({ io, redis, driverId, latitude, longitude }) {
  if (!driverId || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  const userId = await redis.get(riderKey(driverId));
  if (!userId) return;
  const trip = await loadActiveTrip(redis, driverId, userId);
  if (!trip || haversineMeters(latitude, longitude, trip.pickupLat, trip.pickupLng) > ARRIVE_METERS) return;

  const booking = await Booking.findOneAndUpdate(
    { _id: trip.bookingId, status: "accepted" },
    { status: "arrived", arrivedTime: new Date() },
    { new: true }
  );
  if (!booking) return;
  io?.to([`user:${booking.userId}`, `driver:${booking.driverId}`]).emit("statusUpdated", {
    bookingId: booking.id,
    newStatus: "arrived",
  });
}

/** Driver just accepted: they may already be standing at the pickup. */
export async function detectArrivalOnAccept({ io, redis, driverId }) {
  const raw = await redis.get(`driver:${driverId}:location`);
  if (!raw) return;
  const { latitude, longitude } = JSON.parse(raw);
  await detectArrival({ io, redis, driverId, latitude, longitude });
}
