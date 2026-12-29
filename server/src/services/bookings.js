// Changes a customer can make to a booking. The app and the voice agent both
// come through here, so a phone call can never do more than the app allows.
import crypto from "node:crypto";
import Booking from "../models/Booking.js";
import Driver from "../models/Driver.js";
import getRedisClient from "../redisClient.js";
import { cancellationFee, offerWindowSeconds, pickupChangeMaxMeters, pickupWaitSeconds } from "../config/policies.js";
import { pricePerKm } from "../config/price.js";
import { clearActiveTrip, moveActiveTripPickup } from "./activeTrip.js";
import { BASE_FARE, FareError, isLatLng, measureRoute } from "./fare.js";
import { haversineMeters, pickupLatLng } from "./geo.js";
import { getIO } from "./socketService.js";

export class BookingError extends Error {
  constructor(code, message, status = 409, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export const newSupportCode = () => String(crypto.randomInt(0, 10000)).padStart(4, "0");

export function offerDeadline(createdAt, scheduledTime) {
  return new Date(Math.min(
    createdAt.getTime() + offerWindowSeconds() * 1000,
    scheduledTime ? new Date(scheduledTime).getTime() : Infinity
  ));
}

/** Real status, treating a pending booking past its offer window as expired
 * (including older bookings that predate offerExpiresAt). */
export function offerState(booking) {
  if (booking.status !== "pending") return { status: booking.status };
  const deadline = booking.offerExpiresAt || offerDeadline(booking.createdAt, booking.isScheduled && booking.scheduledTime);
  return { status: deadline <= new Date() ? "expired" : "pending", offerExpiresAt: deadline };
}

/** JSON-safe copy for Socket.IO (no ObjectIds or mongoose documents). */
export const plain = (value) => JSON.parse(JSON.stringify(value));

const idOf = (ref) => ref?._id || ref;

export function notify(booking, event, payload) {
  const rooms = [`user:${booking.userId}`];
  if (booking.driverId) rooms.push(`driver:${idOf(booking.driverId)}`);
  getIO()?.to(rooms).emit(event, plain({ bookingId: String(booking._id), ...payload }));
}

/** Frees the driver once their trip is over, if they were on this one. */
export async function releaseDriver(booking) {
  if (!booking.driverId || (booking.isScheduled && !booking.startedAt)) return;
  const driverId = idOf(booking.driverId);
  const released = await Driver.updateOne(
    { _id: driverId, $or: [{ activeBookingId: booking._id }, { activeBookingId: null }] },
    { isAvailable: true, $unset: { activeBookingId: 1, availableUntil: 1, availabilitySocketId: 1 } }
  );
  if (released.matchedCount) await clearActiveTrip(getRedisClient(), driverId);
}

/** Whether this booking can be cancelled now, and what it would cost. */
export function cancellationQuote(booking, now = Date.now()) {
  const { status } = offerState(booking);
  if (!["pending", "accepted", "arrived"].includes(status)) {
    const why = {
      collected: "The goods are already with the driver, so this trip can't be cancelled.",
      completed: "This trip is already completed.",
      cancelled: "This booking is already cancelled.",
      expired: "This request already expired, so there is nothing to cancel.",
    };
    return { allowed: false, fee: 0, status, message: why[status] };
  }
  const fee = waitEndsAt(booking) <= now ? noShowFee(booking) : 0;
  return { allowed: true, fee, status };
}

/** When the driver's free waiting time at the pickup runs out. */
export function waitEndsAt(booking) {
  if (booking.status !== "arrived" || !booking.arrivedTime) return Infinity;
  return new Date(booking.arrivedTime).getTime() + pickupWaitSeconds() * 1000;
}
const noShowFee = (booking) => booking.demo ? 0 : Math.min(cancellationFee(), booking.price || 0);

/** The driver waited the full time and no one responded. */
export async function cancelNoShow({ bookingId, driverId }) {
  const booking = await Booking.findOne({ _id: bookingId, driverId, status: "arrived" });
  if (!booking) throw new BookingError("not_waiting", "You can report this only while waiting at the pickup.");
  if (waitEndsAt(booking) > Date.now()) {
    throw new BookingError("wait_longer", `Please wait ${Math.round(pickupWaitSeconds() / 60)} minutes at the pickup first.`);
  }
  const cancelled = await Booking.findOneAndUpdate(
    { _id: booking._id, driverId, status: "arrived" },
    { status: "cancelled", cancelledAt: new Date(), cancelledBy: "driver", noShow: true, cancellationFee: noShowFee(booking) },
    { new: true }
  );
  if (!cancelled) throw new BookingError("booking_changed", "The booking just changed. Please refresh.");
  await releaseDriver(cancelled);
  notify(cancelled, "statusUpdated", { newStatus: "cancelled", cancelledBy: "driver" });
  return cancelled;
}

/** Cancels for the customer. acceptedFee is the most they agreed to pay; if
 * the fee has gone up since they were told, nothing happens. */
export async function cancelBooking({ bookingId, userId, acceptedFee = 0, source = "app" }) {
  const booking = await Booking.findOne({ _id: bookingId, userId });
  if (!booking) throw new BookingError("not_found", "This booking can't be cancelled.");
  const quote = cancellationQuote(booking);
  if (!quote.allowed) throw new BookingError("not_cancellable", quote.message);
  if (quote.fee > acceptedFee) {
    throw new BookingError("fee_changed", `Cancelling now costs ₹${quote.fee}.`, 409, { fee: quote.fee });
  }
  // Only cancel exactly what was priced. If a driver accepts, arrives or
  // collects in the meantime, their update wins and the customer is re-quoted.
  const cancelled = await Booking.findOneAndUpdate(
    { _id: booking._id, userId, status: booking.status, driverId: booking.driverId ?? null,
      startedAt: booking.startedAt ?? null },
    { status: "cancelled", cancelledAt: new Date(), cancelledBy: "customer", cancelSource: source, cancellationFee: quote.fee },
    { new: true }
  );
  if (!cancelled) throw new BookingError("booking_changed", "The booking just changed. Please check it and try again.");
  await releaseDriver(cancelled);
  notify(cancelled, "statusUpdated", { newStatus: "cancelled", cancelledBy: "customer" });
  return cancelled;
}

/** Checks and prices moving the pickup to `point` ([lat, lng]). Nothing is
 * saved. */
export async function quotePickupChange(booking, point) {
  const { status } = offerState(booking);
  if (status !== "accepted" || booking.paidAt) {
    throw new BookingError("too_late", "The pickup can only be changed while the driver is on the way.");
  }
  if (!isLatLng(point)) throw new BookingError("bad_place", "That place has no usable location.", 400);
  const current = pickupLatLng(booking.src);
  const destn = booking.destn.coordinates.map(Number);
  // Always measured from where it was first booked, so several small changes
  // can't add up to a long one.
  const origin = booking.originalPickup?.length === 2 ? booking.originalPickup : [current.lat, current.lng];
  const fromOriginal = Math.round(haversineMeters(...origin, ...point));
  if (fromOriginal > pickupChangeMaxMeters()) {
    throw new BookingError("too_far",
      `That is ${(fromOriginal / 1000).toFixed(1)} km from the original pickup. The limit is ${pickupChangeMaxMeters() / 1000} km. Nothing is changed. Ask for a place closer to the current pickup, ${String(booking.srcText || "").split(",").slice(0, 2).join(",").trim() || "shown in the app"}.`);
  }
  // Maps often knows a station but not its gates. Then only the written
  // instruction changes, and the fare stays exactly the same.
  if (haversineMeters(current.lat, current.lng, ...point) < 5) {
    return {
      from: [current.lat, current.lng], point, fromOriginalMeters: fromOriginal,
      price: booking.price, distance: booking.distance, duration: booking.duration,
    };
  }
  if (haversineMeters(...point, ...destn) < 10) {
    throw new BookingError("same_as_dropoff", "The new pickup can't be the same as the drop-off.");
  }

  // Keep the surcharges agreed at booking: a move to the next gate must not
  // add a night or rain charge that wasn't there before.
  const perKm = pricePerKm[booking.vehicleType || booking.vehicleId?.type];
  if (!perKm) throw new FareError("invalid_vehicle", "This booking has no vehicle type.");
  const route = await measureRoute(point, destn);
  const agreedRate = booking.price / (BASE_FARE + perKm * (booking.distance || route.distanceKm));
  return {
    from: [current.lat, current.lng],
    point,
    price: Number((agreedRate * (BASE_FARE + perKm * route.distanceKm)).toFixed(2)),
    distance: route.distanceKm,
    duration: route.durationSeconds,
    fromOriginalMeters: fromOriginal,
  };
}

/** Applies a quoted change, but only to the exact booking that was quoted. */
export async function applyPickupChange({ bookingId, userId, change }) {
  const booking = await Booking.findOne({ _id: bookingId, userId });
  if (!booking) throw new BookingError("not_found", "Booking not found.", 404);
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, userId, status: "accepted", "src.coordinates": change.from },
    {
      src: { type: "Point", coordinates: change.point },
      srcText: change.text,
      price: change.price,
      distance: change.distance,
      duration: change.duration,
      originalPickup: booking.originalPickup?.length === 2 ? booking.originalPickup : change.from,
    },
    { new: true }
  );
  if (!updated) throw new BookingError("booking_changed", "The booking just changed. Please check it and try again.");
  const [lat, lng] = change.point;
  await moveActiveTripPickup(getRedisClient(), { driverId: updated.driverId, bookingId: updated._id, lat, lng });
  notify(updated, "pickupChanged", {
    src: updated.src, srcText: updated.srcText, price: updated.price, distance: updated.distance, duration: updated.duration,
  });
  return updated;
}
