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
import { ARRIVE_METERS, clearActiveTrip } from "./activeTrip.js";
import { BookingError, notify } from "./bookings.js";
import { bearingDegrees, haversineMeters, pickupLatLng } from "./geo.js";
import { getIO } from "./socketService.js";

const OSRM = "https://router.project-osrm.org/route/v1/driving";
const OSRM_NEAREST = "https://router.project-osrm.org/nearest/v1/driving";
const TICK_MS = 1000;
const START_METERS = [3000, 3600];
const MAX_DRIVE_METERS = 4000;
// Pins often sit on a building set back from the road, or inside a campus.
const MAX_OFF_ROAD_METERS = 300;
const MAX_DEMO_MS = 40 * 60 * 1000;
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

// After a pickup change, a road past the old pickup looks like a missed stop.
const CLEAR_METERS = 80;
const ROAD_WIDTH_METERS = 25; // to the other side of a divided highway
const MAX_DETOUR = 1.5; // times the shortest road
const GOOD_DETOUR = 1.15; // short enough to stop looking

/** Road geometries through `stops`, shortest first; [] when there is none. */
async function roads(stops, alternatives = false) {
  const line = stops.map((p) => `${p.lng},${p.lat}`).join(";");
  const url = `${OSRM}/${line}?overview=full&geometries=geojson${alternatives ? "&alternatives=3" : ""}`;
  const data = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
  if (data.code !== "Ok" || !Array.isArray(data.routes)) return [];
  return data.routes
    .map((route) => (route?.geometry?.coordinates || []).map(([lng, lat]) => ({ lat, lng })))
    .filter((road) => road.length > 1 && road.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)))
    .sort((a, b) => pathLength(a) - pathLength(b));
}

function pathLength(path) {
  let length = 0;
  for (let i = 1; i < path.length; i++) length += metersBetween(path[i - 1], path[i]);
  return length;
}

/** How close a path comes to a point, including between its vertices. */
function clearance(path, point) {
  const x = (p) => (p.lng - point.lng) * 111320 * Math.cos((point.lat * Math.PI) / 180);
  const y = (p) => (p.lat - point.lat) * 111320;
  let nearest = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = [x(path[i - 1]), y(path[i - 1])];
    const [dx, dy] = [x(path[i]) - ax, y(path[i]) - ay];
    const f = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    nearest = Math.min(nearest, Math.hypot(ax + f * dx, ay + f * dy));
  }
  return nearest;
}

/** A detour point can sit in a side street, giving a drive in and back out. */
function doublesBack(path) {
  const seen = new Set();
  let repeated = 0;
  for (const { lat, lng } of path) {
    const key = `${lat},${lng}`;
    if (seen.has(key)) repeated++;
    seen.add(key);
  }
  return repeated > 2;
}

/** Road points beside a pin. On a divided highway the pin can snap to the far
 * side, which sends the truck kilometres past the pickup to turn round. */
async function stopsBeside(pin) {
  try {
    const url = `${OSRM_NEAREST}/${pin.lng},${pin.lat}?number=8`;
    const { waypoints = [] } = await (await fetch(url, { signal: AbortSignal.timeout(3000) })).json();
    const stops = [];
    for (const { distance, location: [lng, lat] } of waypoints) {
      const near = distance <= waypoints[0].distance + ROAD_WIDTH_METERS;
      if (near && stops.length < 2 && stops.every((s) => metersBetween(s, { lat, lng }) > 5)) stops.push({ lat, lng });
    }
    return stops.length ? stops : [pin];
  } catch {
    return [pin];
  }
}

/** Every road from `from` to either side of the road at `to`, shortest first. */
async function roadsTo(from, to, alternatives) {
  const found = await Promise.all((await stopsBeside(to)).map((stop) => roads([from, stop], alternatives)));
  return found.flat().sort((a, b) => pathLength(a) - pathLength(b));
}

/** The shortest road that stays clear of `avoid`, or simply the shortest when
 * going round would be a long detour. */
async function bestRoad(from, to, avoid) {
  const direct = await roadsTo(from, to, Boolean(avoid));
  if (!avoid || !direct.length || metersBetween(from, avoid) < 2 * CLEAR_METERS || metersBetween(to, avoid) < 2 * CLEAR_METERS) return direct[0];
  const usable = (road) => clearance(road, avoid) >= CLEAR_METERS && pathLength(road) <= MAX_DETOUR * pathLength(direct[0]);
  const clear = direct.find(usable);
  if (clear) return clear;
  const stops = await stopsBeside(to);
  const across = bearingDegrees(from.lat, from.lng, to.lat, to.lng) + 90;
  // [bearing, metres] from the old pickup: beside it first, then all around.
  const tries = [
    [[across, 500], [across + 180, 500]],
    [0, 60, 120, 180, 240, 300].map((bearing) => [bearing, 700]),
  ];
  let best = null;
  for (const points of tries) {
    const found = await Promise.all(points.flatMap(([bearing, meters]) => stops.map((stop) => roads([from, {
      lat: avoid.lat + (meters * Math.cos(bearing * Math.PI / 180)) / 111320,
      lng: avoid.lng + (meters * Math.sin(bearing * Math.PI / 180)) / (111320 * Math.cos((avoid.lat * Math.PI) / 180)),
    }, stop]).catch(() => []))));
    for (const road of found.flat()) {
      if (usable(road) && !doublesBack(road) && (!best || pathLength(road) < pathLength(best))) best = road;
    }
    if (best && pathLength(best) <= GOOD_DETOUR * pathLength(direct[0])) break;
  }
  return best || direct[0];
}

// Never draw a straight shortcut through blocks when routing fails. Only the
// last stretch, from the nearest road to the pin itself, is straight.
export async function roadPath(from, to, avoid) {
  const road = await bestRoad(from, to, avoid);
  if (!road) return null;
  const offRoad = metersBetween(road.at(-1), to);
  if (offRoad > MAX_OFF_ROAD_METERS) {
    throw new BookingError("pickup_off_road", "This pickup is too far from a road for a demo. Move the pin closer to a road.", 422);
  }
  return offRoad > ARRIVE_METERS ? [...road, { lat: to.lat, lng: to.lng }] : road;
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

async function approachPath(pickup) {
  const angle = Math.random() * 2 * Math.PI;
  for (let attempt = 0; attempt < 4; attempt++) {
    const turn = angle + [0, 2, 1, 3][attempt] * (Math.PI / 2);
    const meters = START_METERS[0] + Math.random() * (START_METERS[1] - START_METERS[0]);
    const start = {
      lat: pickup.lat + (meters * Math.cos(turn)) / 111320,
      lng: pickup.lng + (meters * Math.sin(turn)) / (111320 * Math.cos((pickup.lat * Math.PI) / 180)),
    };
    const road = await roadPath(start, pickup).catch((error) => {
      if (error instanceof BookingError) throw error; // the pin itself is the problem
      console.warn("Demo route lookup failed:", error.message);
      return null;
    });
    if (!road) continue;
    const length = pathLength(road);
    const path = advance(road, Math.max(0, length - MAX_DRIVE_METERS));
    // Snapping to a road can put an otherwise distant start next to the pickup.
    if (length >= 2900 && metersBetween(path[0], pickup) >= 2000) return path;
  }
  throw new BookingError("demo_route_unavailable", "Couldn’t find a road route to this pickup. Please try again.", 503);
}

// Store geometry once per approach. Location ticks carry only its revision
// and the next vertex, which also disambiguates loops and switchbacks.
async function publishRoad(driverId, path, pickup) {
  const id = crypto.randomUUID();
  const route = { id, pickup: [pickup.lat, pickup.lng], points: path.map(p => [p.lat, p.lng]) };
  await getRedisClient().set(`driver:${driverId}:demoRoute`, JSON.stringify(route), "PX", MAX_DEMO_MS + 60000);
  return { id, length: path.length };
}

function speedAt(path, cruise, previous) {
  if (path.length < 2) return 0;
  const gap = metersBetween(path[0], path[1]);
  let limit = cruise;
  if (path.length === 2 && gap < 45) limit = Math.min(cruise, Math.max(2, gap / 6));
  if (path.length > 2 && gap < 18) {
    const [a, b, c] = path;
    const turn = bearingDegrees(b.lat, b.lng, c.lat, c.lng) - bearingDegrees(a.lat, a.lng, b.lat, b.lng);
    if (Math.cos(turn * Math.PI / 180) < 0.7) limit *= 0.55;
  }
  return Math.min(previous + cruise * 0.25, limit);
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
    return { driver, user, path, pickup: pickupLatLng(booking.src) };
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
    redis.del(`driver:${driverId}:location`, `driver:${driverId}:persistedAt`, `driver:${driverId}:demoRoute`),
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
export async function runDemo(bookingId, { driver, user, path, pickup: initialPickup }) {
  let socket;
  try {
    const token = jwt.sign({ id: user.id, role: "driver", driverId: driver.id, demo: true }, process.env.JWT_SECRET, { expiresIn: "1h" });
    socket = connect(`http://127.0.0.1:${getIO().httpServer.address().port}`, { transports: ["websocket"], auth: { token }, forceNew: true });
    socket.on("connect", () => socket.emit("driverConnected"));
    socket.on("connect_error", (error) => console.warn("Demo driver connection:", error.message));

    let target = initialPickup;
    let route = await publishRoad(driver.id, path, target);
    let heading = 0;
    let speed = demoDriverSpeed();
    let retries = 0;
    const deadline = Date.now() + MAX_DEMO_MS;
    while (Date.now() < deadline) {
      // Read the booking itself, so a cancellation or a new pickup counts
      // however it was made: in the app, on a call, or by an admin.
      const booking = await Booking.findOne({ _id: bookingId, driverId: driver._id }).select("status src arrivedTime").lean();
      if (!ACTIVE.includes(booking?.status)) break;

      const pickup = pickupLatLng(booking.src);
      if (metersBetween(pickup, target) > 1) {
        const updated = await roadPath(path[0], pickup, target).catch(() => null);
        const gap = updated && metersBetween(path[0], updated[0]);
        if (!updated || gap > MAX_OFF_ROAD_METERS) {
          // Stay at the last known point while waiting for a valid road.
          if (++retries >= 3) break;
          await sleep(2000);
          continue;
        }
        retries = 0;
        target = pickup;
        // The driver may be on the last stretch off the road; drive back to it.
        path = gap > ARRIVE_METERS ? [path[0], ...updated] : updated;
        route = await publishRoad(driver.id, path, target);
      }
      // Volatile: after a reconnect only the newest position matters.
      const { lat, lng } = path[0];
      if (path.length > 1) heading = bearingDegrees(lat, lng, path[1].lat, path[1].lng);
      if (!socket.connected) {
        await sleep(200);
        continue;
      }
      socket.volatile.emit("driverLocationUpdate", {
        latitude: lat, longitude: lng, heading,
        routeId: route.id, nextIndex: route.length - path.length + 1,
      });
      await sleep(TICK_MS);
      if (booking.status === "arrived" && path.length === 1) {
        const waited = (Date.now() - booking.arrivedTime) / 1000;
        if (waited >= pickupWaitSeconds()) break;
        if (waited >= demoDriverWaitSeconds() && !(await onCall(bookingId))) break;
      }
      if (!socket.connected) continue;
      speed = speedAt(path, demoDriverSpeed(), speed);
      path = advance(path, speed * TICK_MS / 1000);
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
