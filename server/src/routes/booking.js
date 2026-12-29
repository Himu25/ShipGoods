import express from "express";
import mongoose from "mongoose";
import Booking from "../models/Booking.js";
import { findNearbyDrivers, takingOffers, PICKUP_RADIUS_M } from "../services/nearbyDrivers.js";
import { getIO } from "../services/socketService.js";
import Vehicle from "../models/Vehicle.js";
import Driver from "../models/Driver.js";
import {
  authenticateToken,
  authorizeRole,
  requireDriver,
  resolveDriverId,
} from "../middleware/index.js";
import getRedisClient from "../redisClient.js";
import { cacheActiveTrip, detectArrivalOnAccept } from "../services/activeTrip.js";
import {
  BookingError, cancelBooking, cancellationQuote, cancelNoShow, newSupportCode, offerDeadline,
  offerState, plain, releaseDriver, waitEndsAt,
} from "../services/bookings.js";
import { createDemoDriver, deleteDemoDriver, endDemo, runDemo } from "../services/demoDriver.js";
import { FareError, isLatLng, readQuote } from "../services/fare.js";
import { haversineMeters, pickupLatLng } from "../services/geo.js";
import { CALLABLE_STATUSES, demoDriverWaitSeconds, offerWindowSeconds } from "../config/policies.js";

const router = express.Router();

const presentBooking = (booking) => ({
  ...(booking.toObject ? booking.toObject() : booking),
  ...offerState(booking),
});

// Statuses a driver moves a booking through after accepting it.
const DRIVER_STATUSES = ["arrived", "collected", "completed", "cancelled"];
const STATUS_TIME_FIELD = {
  arrived: "arrivedTime",
  collected: "collectedTime",
  completed: "completedTime",
};

/** Known business errors keep their message; anything else is a 500. */
function fail(res, error, fallback) {
  if (error instanceof BookingError || error instanceof FareError) {
    return res.status(error.status).json({ code: error.code, message: error.message, ...error.extra });
  }
  console.error(fallback, error.message);
  res.status(500).json({ message: fallback });
}

function validId(req, res, key) {
  if (mongoose.isValidObjectId(req.params[key])) return true;
  res.status(400).json({ message: "Invalid booking id." });
  return false;
}

/** Pending trip offers for online drivers (polling fallback). */
router.get(
  "/booking/pending",
  authenticateToken,
  requireDriver,
  async (req, res) => {
    try {
      const driver = await Driver.findOne({ _id: req.driverId, ...takingOffers() })
        .select("currentLocation vehicleId").populate("vehicleId", "type").lean();
      if (!driver?.vehicleId) return res.json({ bookings: [] });
      const [lng, lat] = driver?.currentLocation?.coordinates || [];
      const recent = Booking.find({
        status: "pending",
        $nor: [{ isScheduled: true, scheduledTime: { $lte: new Date() } }],
        $or: [{ vehicleType: { $exists: false } }, { vehicleType: driver?.vehicleId?.type || "" }],
        createdAt: { $gt: new Date(Date.now() - offerWindowSeconds() * 1000) },
        offerExpiresAt: { $not: { $lte: new Date() } },
      })
        .sort({ createdAt: -1 })
        .lean()
        .cursor();
      // Limit after the radius check so busy cities cannot hide a local offer.
      const bookings = [];
      try {
        for await (const offer of recent) {
          const p = pickupLatLng(offer.src);
          if (p && Number.isFinite(lat) && haversineMeters(lat, lng, p.lat, p.lng) <= PICKUP_RADIUS_M) {
            bookings.push(offer);
            if (bookings.length === 10) break;
          }
        }
      } finally {
        await recent.close();
      }
      res.status(200).json({ bookings });
    } catch (error) {
      console.error("Pending bookings error:", error.message);
      res.status(500).json({ message: "Error fetching pending bookings." });
    }
  }
);

router.post(
  "/booking/create",
  authenticateToken,
  authorizeRole("user"),
  async (req, res) => {
    const {
      src,
      destn,
      quoteToken,
      srcText,
      destnText,
      isScheduled,
      scheduledTime,
      vehicleType,
    } = req.body;

    // Coordinates are stored [lat, lng] throughout this codebase (see geo.js).
    if (!isLatLng(src?.coordinates) || !isLatLng(destn?.coordinates)) {
      return res.status(400).json({ message: "src and destn need [lat, lng] coordinates." });
    }
    if (isScheduled && !(Date.parse(scheduledTime) > Date.now())) {
      return res.status(400).json({ message: "Choose a future pickup time." });
    }
    if (!Vehicle.schema.path("type").enumValues.includes(vehicleType)) {
      return res.status(400).json({ message: "Choose a valid vehicle." });
    }

    try {
      // Price, distance and duration come from our signed quote only.
      const fare = readQuote(quoteToken, { src: src.coordinates, destn: destn.coordinates, vehicleType });
      const [latitude, longitude] = src.coordinates;
      const drivers = await findNearbyDrivers({ latitude, longitude }, vehicleType);
      if (!drivers.length && req.body.waitForDriver !== true) {
        return res.status(409).json({ message: "No drivers available. Refresh or choose another vehicle." });
      }
      const savedBooking = await Booking.create({
        distance: fare.distanceKm,
        duration: fare.durationSeconds,
        src: { type: "Point", coordinates: src.coordinates },
        destn: { type: "Point", coordinates: destn.coordinates },
        userId: req.user.id,
        price: fare.price,
        supportCode: newSupportCode(),
        srcText,
        destnText,
        status: "pending",
        offerExpiresAt: offerDeadline(new Date(), isScheduled && scheduledTime),
        isScheduled: Boolean(isScheduled),
        scheduledTime: isScheduled ? scheduledTime : undefined,
        vehicleType,
      });

      const rooms = drivers.map(driver => "offers:" + driver._id);
      // The support code is the customer's secret; drivers never get it.
      const { supportCode, ...offer } = savedBooking.toObject();
      if (rooms.length) getIO()?.to(rooms).emit("pickupRequested", plain(offer));

      res.status(201).json({
        message: "Booking added successfully.",
        booking: savedBooking,
      });
    } catch (error) {
      if (error.name === "ValidationError") return res.status(400).json({ message: "Error adding booking." });
      fail(res, error, "Error adding booking.");
    }
  }
);

/** What cancelling would cost right now. */
router.get("/booking/:id/cancel-quote", authenticateToken, authorizeRole("user"), async (req, res) => {
  if (!validId(req, res, "id")) return;
  const booking = await Booking.findOne({ _id: req.params.id, userId: req.user.id }).catch(() => null);
  if (!booking) return res.status(404).json({ message: "Booking not found." });
  res.json(cancellationQuote(booking));
});

router.put("/booking/:id/cancel", authenticateToken, authorizeRole("user"), async (req, res) => {
  if (!validId(req, res, "id")) return;
  try {
    const booking = await cancelBooking({
      bookingId: req.params.id,
      userId: req.user.id,
      acceptedFee: Number(req.body?.acceptedFee) || 0,
    });
    res.json({ booking });
  } catch (error) {
    fail(res, error, "Could not cancel pickup. Please try again.");
  }
});

router.get(
  "/booking/scheduled/:driverId",
  authenticateToken,
  requireDriver,
  async (req, res) => {
    // A driver only sees their own schedule, whatever id is in the URL.
    try {
      const bookings = await Booking.find({
        driverId: req.driverId,
        isScheduled: true,
        status: "accepted",
      });

      res.status(200).json({
        message: "Scheduled bookings fetched successfully.",
        bookings,
      });
    } catch (error) {
      console.error("Scheduled bookings error:", error.message);
      res.status(500).json({ message: "Error fetching bookings." });
    }
  }
);

async function activateTracking(booking) {
  const driverId = String(booking.driverId);
  const pickup = pickupLatLng(booking.src);
  const redis = getRedisClient();
  await redis.set(`driverAssignedToUser:${driverId}`, String(booking.userId));
  await cacheActiveTrip(redis, {
    driverId,
    userId: booking.userId,
    bookingId: booking._id,
    pickupLat: pickup.lat,
    pickupLng: pickup.lng,
  });
  const io = getIO();
  if (io) detectArrivalOnAccept({ io, redis, driverId }).catch(error => {
    console.error("Arrival check on accept failed:", error.message);
  });
}

// Reserve one driver for one trip. Release only our own reservation if the
// customer cancels or another driver claims the booking in the meantime.
async function claimTrip(driverFilter, bookingFilter, changes) {
  const reserved = await Driver.updateOne(
    { ...driverFilter, isAvailable: true, activeBookingId: null },
    { isAvailable: false, activeBookingId: bookingFilter._id }
  );
  if (!reserved.matchedCount) return null;
  let booking;
  try {
    booking = await Booking.findOneAndUpdate(bookingFilter, { ...changes, startedAt: new Date() }, { new: true });
    return booking;
  } finally {
    if (!booking) {
      await Driver.updateOne(
        { _id: driverFilter._id, activeBookingId: bookingFilter._id },
        { isAvailable: true, $unset: { activeBookingId: 1 } }
      );
    }
  }
}

// Notify from the committed booking, even if the driver's jobs screen
// disconnects as it navigates to the trip map.
async function announceAccepted(booking, driver) {
  getIO()?.to("user:" + booking.userId).emit("bookingAccepted", {
    bookingId: booking.id, driverId: String(driver._id), driverName: driver.name,
  });
  if (!booking.isScheduled) await activateTracking(booking);
}

/** The customer asked to see a demo: a pretend driver takes this request. */
router.post("/booking/:id/demo-driver", authenticateToken, authorizeRole("user"), async (req, res) => {
  if (!validId(req, res, "id")) return;
  const filter = { _id: req.params.id, userId: req.user.id, status: "pending" };
  let demo, booking;
  try {
    const request = await Booking.findOne({ _id: req.params.id, userId: req.user.id });
    if (!request) return res.status(404).json({ message: "Booking not found." });
    if (offerState(request).status !== "pending" || request.isScheduled) {
      return res.status(409).json({ message: "A demo can only start while we are finding a driver." });
    }
    if (await Booking.exists({ userId: req.user.id, demo: true, status: { $in: ["accepted", "arrived"] } })) {
      return res.status(409).json({ message: "You already have a demo running. Finish or cancel it first." });
    }
    demo = await createDemoDriver(request);
    booking = await claimTrip(
      { _id: demo.driver._id },
      { ...filter, offerExpiresAt: { $not: { $lte: new Date() } } },
      { driverId: demo.driver._id, vehicleId: demo.driver.vehicleId, status: "accepted", demo: true }
    );
    if (!booking) {
      await deleteDemoDriver(demo.driver._id);
      return res.status(409).json({ message: "This request just changed. Please check it again." });
    }
    await announceAccepted(booking, demo.driver);
    void runDemo(booking._id, demo); // cleans up after itself
    res.json({ message: "Demo driver assigned.", driverName: demo.driver.name });
  } catch (error) {
    if (booking) await endDemo(booking._id, demo.driver._id).catch(() => {});
    else if (demo) await deleteDemoDriver(demo.driver._id).catch(() => {});
    fail(res, error, "Couldn't start the demo. Please try again.");
  }
});

router.post("/booking/:id/start", authenticateToken, requireDriver, async (req, res) => {
  if (!validId(req, res, "id")) return;
  try {
    const booking = await claimTrip(
      { _id: req.driverId, demo: { $exists: false } },
      { _id: req.params.id, driverId: req.driverId, status: "accepted", isScheduled: true,
        scheduledTime: { $lte: new Date() }, startedAt: null },
      {}
    );
    if (!booking) return res.status(409).json({ message: "Check the scheduled time and finish any active trip first." });
    await activateTracking(booking);
    getIO()?.to("user:" + booking.userId).emit("statusUpdated", {
      bookingId: booking.id, newStatus: "accepted", startedAt: booking.startedAt,
    });
    res.json({ booking });
  } catch {
    res.status(500).json({ message: "Could not start this trip. Refresh your schedule." });
  }
});

router.post("/booking/accept", authenticateToken, requireDriver, async (req, res) => {
  const { bookingId } = req.body;
  const driverId = req.driverId;
  if (!mongoose.isValidObjectId(bookingId)) {
    return res.status(400).json({ message: "Invalid booking id." });
  }

  try {
    const offer = await Booking.findById(bookingId);
    if (!offer) return res.status(404).json({ message: "Booking not found." });
    if (presentBooking(offer).status !== "pending") {
      return res.status(409).json({ message: "This offer is no longer available." });
    }

    // Recheck proximity and vehicle class in case the driver has moved or
    // changed vehicles while the offer was open.
    const pickup = pickupLatLng(offer.src);
    const driver = await Driver.findOne({ _id: driverId, ...takingOffers() })
      .populate("vehicleId", "type").lean();
    if (!driver) return res.status(409).json({ message: "Go online with your current location to accept trips." });
    const [lng, lat] = driver.currentLocation.coordinates;
    if (!pickup || haversineMeters(lat, lng, pickup.lat, pickup.lng) > PICKUP_RADIUS_M) {
      return res.status(409).json({ message: "This pickup is outside your service area." });
    }
    if (!driver.vehicleId || (offer.vehicleType && driver.vehicleId.type !== offer.vehicleType)) {
      return res.status(400).json({ message: "This booking needs a different vehicle." });
    }

    const filter = { _id: bookingId, status: "pending", offerExpiresAt: { $not: { $lte: new Date() } } };
    const changes = { driverId, vehicleId: driver.vehicleId._id, status: "accepted" };
    const updatedBooking = offer.isScheduled
      ? await Booking.findOneAndUpdate(filter, changes, { new: true })
      : await claimTrip({ _id: driverId, vehicleId: driver.vehicleId._id, ...takingOffers() }, filter, changes);
    if (!updatedBooking) return res.status(409).json({ message: "This offer is no longer available." });

    await announceAccepted(updatedBooking, driver);

    res.status(200).json({
      message: "Booking accepted successfully.",
      booking: updatedBooking,
    });
  } catch (error) {
    console.error("Accept booking error:", error.message);
    res.status(500).json({ message: "Error accepting booking." });
  }
});

router.get("/bookings", authenticateToken, async (req, res) => {
  try {
    const bookings = await Booking.find({ userId: req.user.id })
      .populate("userId", "name email phone")
      .sort({ createdAt: -1 });

    res.status(200).json(bookings.map(presentBooking));
  } catch (error) {
    console.error("List bookings error:", error.message);
    res.status(500).json({ message: "Error fetching booking." });
  }
});

/** The customer's code for this booking, created on first view for bookings
 * made before codes existed. */
async function supportCodeFor(bookingId) {
  await Booking.updateOne({ _id: bookingId, supportCode: null }, { supportCode: newSupportCode() });
  return (await Booking.findById(bookingId).select("supportCode").lean())?.supportCode;
}

router.get("/booking/:id", authenticateToken, async (req, res) => {
  if (!validId(req, res, "id")) return;

  try {
    const booking = await Booking.findById(req.params.id)
      .populate("driverId")
      .populate("vehicleId", "numberPlate model type");
    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    // The customer, the assigned driver, or an admin.
    const isOwner = String(booking.userId) === String(req.user.id);
    const isAdmin = req.user.role === "admin";
    const isAssignedDriver =
      !isOwner &&
      !isAdmin &&
      Boolean(booking.driverId) &&
      String(booking.driverId._id) === (await resolveDriverId(req.user));
    if (!isOwner && !isAdmin && !isAssignedDriver) {
      return res.sendStatus(403);
    }

    const result = presentBooking(booking);
    if (isOwner) {
      if (CALLABLE_STATUSES.includes(result.status)) {
        // The line the customer may call, only while calling is allowed.
        result.support = { phone: process.env.SARVAM_AGENT_PHONE_NUMBER || null, code: await supportCodeFor(booking._id) };
      }
    }
    if (result.status === "arrived") {
      const demoEnd = result.demo ? booking.arrivedTime.getTime() + demoDriverWaitSeconds() * 1000 : Infinity;
      result.waitEndsAt = new Date(Math.min(waitEndsAt(booking), demoEnd));
    }
    // Lets the app count down correctly on a phone whose clock is wrong.
    result.serverTime = new Date();
    res.status(200).json({ booking: result });
  } catch (error) {
    console.error("Get booking error:", error.message);
    res.status(500).json({ message: "Error fetching booking." });
  }
});

router.put(
  "/booking/update-status/:bookingId",
  authenticateToken,
  requireDriver,
  async (req, res) => {
    if (!validId(req, res, "bookingId")) return;
    const { status } = req.body;

    if (!DRIVER_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Invalid status provided." });
    }

    try {
      if (status === "cancelled" && req.body.noShow === true) {
        const booking = await cancelNoShow({ bookingId: req.params.bookingId, driverId: req.driverId });
        return res.json({ message: "Booking cancelled.", booking });
      }
      const updateFields = { status };
      if (status === "cancelled") Object.assign(updateFields, { cancelledAt: new Date(), cancelledBy: "driver" });
      if (STATUS_TIME_FIELD[status]) updateFields[STATUS_TIME_FIELD[status]] = new Date();
      // GPS may have marked the arrival already; don't restart the wait.
      if (status === "arrived" && (await Booking.exists({ _id: req.params.bookingId, status: "arrived", arrivedTime: { $ne: null } }))) {
        delete updateFields.arrivedTime;
      }

      // Only the driver assigned to the booking can move it along.
      const updatedBooking = await Booking.findOneAndUpdate(
        { _id: req.params.bookingId, driverId: req.driverId, status: { $in: ["accepted", "arrived", "collected"] },
          ...(status === "cancelled" ? {} : { $or: [{ isScheduled: { $ne: true } }, { startedAt: { $ne: null } }] }) },
        updateFields,
        { new: true }
      );

      if (!updatedBooking) {
        return res.status(404).json({ message: "Booking not found." });
      }

      if (status === "completed" || status === "cancelled") await releaseDriver(updatedBooking);

      res.status(200).json({
        message: "Booking status updated successfully.",
        booking: updatedBooking,
      });
    } catch (error) {
      fail(res, error, "Server error while updating booking status.");
    }
  }
);

router.put("/booking/:bookingId/rate", authenticateToken, async (req, res) => {
  if (!validId(req, res, "bookingId")) return;
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: "Rating must be an integer from 1 to 5" });
  }

  try {
    const updatedBooking = await Booking.findOneAndUpdate(
      { _id: req.params.bookingId, userId: req.user.id },
      { rating },
      { new: true }
    );

    if (!updatedBooking) {
      return res.status(404).json({ error: "Booking not found" });
    }

    res.status(200).json({ message: "Rating updated successfully" });
  } catch (error) {
    console.error("Rate booking error:", error.message);
    res.status(500).json({ error: "Failed to update rating" });
  }
});

export default router;
