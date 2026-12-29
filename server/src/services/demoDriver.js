// A pretend driver, created only when a customer asks to see a demo. It uses
// its own login and Socket.IO connection exactly like the driver app, so
// tracking, arrival, support calls, cancelling and pickup changes all run the
// real code. It drives to the pickup, waits a little, and is then deleted.
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { io as connect } from "socket.io-client";
import { demoDriverSpeed, demoDriverWaitSeconds, pickupWaitSeconds } from "../config/policies.js";
import Booking from "../models/Booking.js";
import Driver from "../models/Driver.js";
import InboundCall from "../models/InboundCall.js";
import User from "../models/User.js";
import Vehicle from "../models/Vehicle.js";
import getRedisClient from "../redisClient.js";
import { clearActiveTrip } from "./activeTrip.js";
import { notify } from "./bookings.js";
import { bearingDegrees, haversineMeters, pickupLatLng } from "./geo.js";
import { getIO } from "./socketService.js";

const OSRM = "https://router.project-osrm.org/route/v1/driving";
const TICK_MS = 1000;
const START_METERS = [2000, 2500];
const MAX_DRIVE_METERS = 3000; // about 5 minutes; long detours are cut short
const MAX_DEMO_MS = 20 * 60 * 1000;
const ACTIVE = ["accepted", "arrived"];

const NAMES = [
  "Ramesh Yadav", "Suresh Kumar", "Imran Khan", "Vikram Singh", "Manoj Gupta", "Anil Chauhan",
  "Rakesh Bisht", "Sanjay Pal", "Farhan Ali", "Deepak Joshi", "Gopal Das", "Harpreet Singh",
  "Arjun Mehra", "Sunil Verma", "Kavita Negi", "Pooja Rawat",
];
const MODELS = {
  car: ["Maruti Swift Dzire", "Honda Amaze", "Tata Tiago"],
  truck: ["Tata Ace Gold", "Mahindra Bolero Pickup", "Ashok Leyland Dost"],
  motorcycle: ["Honda Activa 6G", "Bajaj Pulsar 150", "Hero Splendor"],
  bus: ["Force Traveller", "Tata Winger", "Eicher Skyline"],
};
const pick = (list) => list[crypto.randomInt(list.length)];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Road points from one place to another, ending exactly at `to`. */
async function roadPath(from, to) {
  try {
    const url = `${OSRM}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const data = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
    const points = data?.routes?.[0]?.geometry?.coordinates;
    if (data.code === "Ok" && points?.length > 1) return [...points.map(([lng, lat]) => ({ lat, lng })), to];
  } catch (error) {
    console.warn("Demo route unavailable, driving straight:", error.message);
  }
  return [from, to];
}

const metersBetween = (a, b) => haversineMeters(a.lat, a.lng, b.lat, b.lng);

/** The point `meters` along `path`, and the points still ahead of it. */
function advance(path, meters) {
  let [at, ...ahead] = path;
  while (ahead.length) {
    const step = metersBetween(at, ahead[0]);
    if (step > meters) {
      const f = meters / step;
      return [{ lat: at.lat + (ahead[0].lat - at.lat) * f, lng: at.lng + (ahead[0].lng - at.lng) * f }, ...ahead];
    }
    meters -= step;
    at = ahead.shift();
  }
  return [at];
}

/** A road approach to the pickup, starting a few minutes away. */
async function approachPath(pickup) {
  const meters = START_METERS[0] + Math.random() * (START_METERS[1] - START_METERS[0]);
  const angle = Math.random() * 2 * Math.PI;
  const start = {
    lat: pickup.lat + (meters * Math.cos(angle)) / 111320,
    lng: pickup.lng + (meters * Math.sin(angle)) / (111320 * Math.cos((pickup.lat * Math.PI) / 180)),
  };
  const path = await roadPath(start, pickup);
  let length = 0;
  for (let i = 1; i < path.length; i += 1) length += metersBetween(path[i - 1], path[i]);
  return advance(path, Math.max(0, length - MAX_DRIVE_METERS));
}

/** Creates the driver, vehicle and login. Returns them with the road to take. */
export async function createDemoDriver(booking) {
  const path = await approachPath(pickupLatLng(booking.src));
  const name = pick(NAMES);
  const type = booking.vehicleType || "car";
  const driverId = new mongoose.Types.ObjectId();
  const adminId = booking.userId; // required, but keeps it out of every real fleet
  try {
    const vehicle = await Vehicle.create({
      type, model: pick(MODELS[type]), numberPlate: `DEMO${crypto.randomInt(100000, 1000000)}`, adminId, driverId,
    });
    const driver = await Driver.create({
      _id: driverId, name, licenseNumber: "DEMO", adminId, vehicleId: vehicle._id, demo: "bot", demoOwnerId: booking.userId,
      currentLocation: { type: "Point", coordinates: [path[0].lng, path[0].lat] },
    });
    const user = await User.create({
      name, email: `${driverId}@demo.shipgoods.local`, password: crypto.randomBytes(24).toString("hex"), role: "driver", driverId,
    });
    return { driver, user, path };
  } catch (error) {
    await deleteDemoDriver(driverId);
    throw error;
  }
}

export async function deleteDemoDriver(driverId) {
  const redis = getRedisClient();
  await Promise.all([
    User.deleteOne({ driverId, role: "driver" }),
    Vehicle.deleteMany({ driverId }),
    Driver.deleteOne({ _id: driverId, demo: "bot" }),
    clearActiveTrip(redis, driverId),
    redis.del(`driver:${driverId}:location`, `driver:${driverId}:persistedAt`),
  ]);
}

/** Ends the demo if it is still running, then removes its driver. Free, and
 * never "completed", because nothing was delivered. */
export async function endDemo(bookingId, driverId) {
  const ended = await Booking.findOneAndUpdate(
    { _id: bookingId, driverId, demo: true, status: { $in: ACTIVE } },
    { status: "cancelled", cancelledAt: new Date() },
    { new: true }
  );
  await deleteDemoDriver(driverId);
  await Booking.updateOne({ _id: bookingId, driverId, demo: true }, { $unset: { driverId: 1, vehicleId: 1 } });
  if (ended) notify(ended, "statusUpdated", { newStatus: "cancelled" });
}

/** Don't pull the booking away while the customer is on a support call. */
const onCall = (bookingId) => InboundCall.exists({
  bookingId, status: "active", createdAt: { $gt: new Date(Date.now() - 6 * 60 * 1000) },
});

/** Drives the created driver to the pickup, following the booking as it
 * changes, until it is cancelled or the demo is over. */
export async function runDemo(bookingId, { driver, user, path }) {
  let socket;
  try {
    const token = jwt.sign({ id: user.id, role: "driver", driverId: driver.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
    socket = connect(`http://127.0.0.1:${getIO().httpServer.address().port}`, { transports: ["websocket"], auth: { token }, forceNew: true });
    socket.on("connect", () => socket.emit("driverConnected"));
    socket.on("connect_error", (error) => console.warn("Demo driver connection:", error.message));

    let target = path.at(-1);
    let heading = 0;
    let arrivedAt = null;
    const deadline = Date.now() + MAX_DEMO_MS;
    while (Date.now() < deadline) {
      // Read the booking itself, so a cancellation or a new pickup counts
      // however it was made: in the app, on a call, or by an admin.
      const booking = await Booking.findOne({ _id: bookingId, driverId: driver._id }).select("status src").lean();
      if (!ACTIVE.includes(booking?.status)) break;

      const pickup = pickupLatLng(booking.src);
      if (metersBetween(pickup, target) > 1) {
        target = pickup;
        path = await roadPath(path[0], pickup);
      }
      if (booking.status === "arrived") {
        arrivedAt ??= Date.now();
        const waited = (Date.now() - arrivedAt) / 1000;
        if (waited >= pickupWaitSeconds()) break;
        if (waited >= demoDriverWaitSeconds() && !(await onCall(bookingId))) break;
      }
      // Volatile: after a reconnect only the newest position matters.
      const { lat, lng } = path[0];
      socket.volatile.emit("driverLocationUpdate", { latitude: lat, longitude: lng, heading });
      await sleep(TICK_MS);
      if (!socket.connected) continue;
      path = advance(path, (demoDriverSpeed() * TICK_MS) / 1000);
      if (metersBetween({ lat, lng }, path[0]) > 0.5) heading = bearingDegrees(lat, lng, path[0].lat, path[0].lng);
    }
  } catch (error) {
    console.error(`Demo for booking ${bookingId} stopped:`, error.message);
  } finally {
    socket?.close();
    await endDemo(bookingId, driver._id).catch((error) => console.error("Demo cleanup failed:", error.message));
  }
}

/** A restart stops the drivers, so finish the demos it interrupted. */
export async function endInterruptedDemos() {
  const left = await Booking.find({ demo: true, driverId: { $ne: null } }).select("driverId").lean();
  for (const booking of left) await endDemo(booking._id, booking.driverId);
  if (left.length) console.log(`Ended ${left.length} interrupted demo(s)`);
}
