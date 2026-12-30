// The demo driver, end to end on a real HTTP and Socket.IO server with local
// MongoDB and Redis. Only the road route and Google are faked.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { io as connect } from "socket.io-client";
import Booking from "../src/models/Booking.js";
import Driver from "../src/models/Driver.js";
import InboundCall from "../src/models/InboundCall.js";
import User from "../src/models/User.js";
import Vehicle from "../src/models/Vehicle.js";
import bookings from "../src/routes/booking.js";
import voice from "../src/routes/voiceInbound.js";
import getRedisClient from "../src/redisClient.js";
import { endInterruptedDemos, roadPath } from "../src/services/demoDriver.js";
import { haversineMeters } from "../src/services/geo.js";
import { getIO, initializeSocket } from "../src/services/socketService.js";

const dbName = "shipgoods_test_" + randomUUID().replaceAll("-", "");
const PICKUP = [28.63, 77.21];
const PHONE = "+919800000011";
const realFetch = globalThis.fetch;
let besidePin = [], farSide = null;
let base, redis, user, token, rider, events, routingOffline, roadEndsShort;

before(async () => {
  Object.assign(process.env, {
    JWT_SECRET: randomUUID(), REDIS_URL: "redis://127.0.0.1:6379", GOOGLE_MAPS_API_KEY: "test", VOICE_START_SECRET: "start-secret",
    SARVAM_AGENT_PHONE_NUMBER: "+911100000000", VOICE_DISABLED_TOOLS: "",
  });
  redis = getRedisClient();
  redis.options.keyPrefix = dbName + ":";
  await mongoose.connect("mongodb://127.0.0.1:27017/" + dbName);
  await Promise.all([InboundCall.init(), Driver.init(), User.init()]);
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
    if (target.includes("places:searchText")) {
      return Response.json({ places: [{ displayName: { text: "Sai Hospital" }, formattedAddress: "Sai Hospital, New Delhi",
        location: { latitude: PICKUP[0] + 0.009, longitude: PICKUP[1] } }] });
    }
    if (target.includes("project-osrm")) {
      if (routingOffline) return Response.json({ code: "NoRoute" });
      if (target.includes("/nearest/")) return Response.json({ code: "Ok", waypoints: besidePin });
      const points = target.split("/driving/")[1].split("?")[0].split(";").map((p) => p.split(",").map(Number));
      points.at(-1)[1] += roadEndsShort / 111320; // the nearest road can be some way from the pin
      // The far side of a divided highway is reached only by turning round.
      if (farSide && points.at(-1)[0] === farSide[0]) points.splice(-1, 0, [farSide[0], farSide[1] + 0.02]);
      return Response.json({ code: "Ok", routes: [{ distance: 10000, duration: 1200, geometry: { coordinates: points } }] });
    }
    return new Response("offline", { status: 503 });
  };
  const app = express();
  app.use(express.json());
  app.use("/api", bookings, voice);
  const server = createServer(app);
  initializeSocket(server, redis);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  base = origin + "/api";
  user = await User.create({ name: "Asha Rao", phone: PHONE, phoneLogin: true, password: "secret1" });
  token = jwt.sign({ id: user.id, role: "user" }, process.env.JWT_SECRET);
  rider = connect(origin, { transports: ["websocket"], auth: { token } });
  rider.onAny((name, data) => events.push({ name, ...data }));
  await once(rider, "connect");
  rider.emit("registerUser");
});

after(async () => {
  // Let the last demo notice it is over before closing its database.
  await until(async () => (await getIO().fetchSockets()).length === 1, "the demo driver to disconnect");
  await new Promise((r) => setTimeout(r, 300));
  globalThis.fetch = realFetch;
  rider?.close();
  const { adapter } = getIO().of("/");
  await getIO().close();
  adapter.pubClient.disconnect();
  adapter.subClient.disconnect();
  const keys = await redis.keys(dbName + ":*");
  if (keys.length) await redis.del(keys.map((key) => key.slice(dbName.length + 1)));
  redis.disconnect();
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  events = [];
  routingOffline = false;
  roadEndsShort = 0;
  Object.assign(process.env, { DEMO_DRIVER_SPEED_MPS: "10", DEMO_DRIVER_WAIT_SECONDS: "0" });
  await Promise.all([Booking.deleteMany(), InboundCall.deleteMany()]);
});

async function send(path, body, { auth = token, method = "POST" } = {}) {
  const res = await realFetch(base + path, {
    method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth }, body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}
const request = (extra) => Booking.create({
  userId: user.id, status: "pending", price: 680, distance: 10, duration: 1200, vehicleType: "truck",
  src: { type: "Point", coordinates: PICKUP }, destn: { type: "Point", coordinates: [28.7, 77.3] },
  srcText: "Metro Gate 5, Delhi", destnText: "Karol Bagh, Delhi", offerExpiresAt: new Date(Date.now() + 60000), ...extra,
});
const demo = (booking, options) => send(`/booking/${booking.id}/demo-driver`, {}, options);
async function until(check, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await check();
    if (value) return value;
  }
  assert.fail("Timed out waiting for " + what);
}
const nothingLeft = async () => {
  const [drivers, vehicles, logins, keys] = await Promise.all([
    Driver.countDocuments(), Vehicle.countDocuments(), User.countDocuments({ role: "driver" }), redis.keys(dbName + ":driver*"),
  ]);
  return !drivers && !vehicles && !logins && !keys.filter((key) => !key.includes("MoveTrend")).length;
};
const locations = () => events.filter((event) => event.name === "locationUpdate");

test("a pin set back from the road still gets a demo that reaches it", async () => {
  process.env.DEMO_DRIVER_SPEED_MPS = "700";
  roadEndsShort = 200;
  const booking = await request();
  assert.equal((await demo(booking)).status, 200);
  await until(() => events.some((e) => e.name === "statusUpdated" && e.newStatus === "arrived"), "arrival at the pin");
  await until(nothingLeft, "the demo to be cleaned up");

  roadEndsShort = 900;
  const remote = await demo(await request());
  assert.deepEqual([remote.status, remote.code], [422, "pickup_off_road"], "says what to change");
});

test("a demo driver accepts, drives in over the socket, arrives, and is deleted", async () => {
  process.env.DEMO_DRIVER_SPEED_MPS = "700";
  const booking = await request();
  const started = await demo(booking);
  assert.equal(started.status, 200);
  const shown = (await send("/booking/" + booking.id, null, { method: "GET" })).booking;
  assert.equal(shown.status, "accepted");
  assert.equal(shown.driverId.demo, "bot");
  assert.equal(shown.driverId.name, started.driverName);
  assert.equal(shown.vehicleId.type, "truck");
  assert.deepEqual(shown.support.codes, []);
  assert.deepEqual([shown.price, shown.distance, shown.duration], [680, 10, 1200]);

  const firstFix = await until(() => locations()[0], "first GPS fix");
  const driverId = shown.driverId._id;
  assert.ok(firstFix.routeId);
  assert.ok(haversineMeters(firstFix.latitude, firstFix.longitude, ...PICKUP) > 2900);
  rider.emit("requestDriverLocation", driverId);
  const { route } = await until(() => locations().find(p => p.route), "route for a new viewer");
  assert.equal(route.id, firstFix.routeId);
  assert.deepEqual(route.points, [[firstFix.latitude, firstFix.longitude], PICKUP]);
  assert.deepEqual(route.pickup, PICKUP);
  rider.emit("requestDriverLocation", driverId, route.id);
  await until(() => locations().length >= 3, "a second location reply");
  assert.equal(locations().filter(p => p.route).length, 1);

  await until(() => events.some((e) => e.name === "statusUpdated" && e.newStatus === "cancelled"), "the demo to end", 14000);
  assert.ok(locations().length >= 3, "positions were streamed");
  const [first, last] = [locations()[0], locations().at(-1)];
  assert.ok(Math.abs(first.latitude - PICKUP[0]) + Math.abs(first.longitude - PICKUP[1]) > 0.005);
  assert.ok(Math.abs(last.latitude - PICKUP[0]) < 1e-6);
  assert.equal(last.nextIndex, route.points.length);
  const order = events.filter((e) => e.name !== "locationUpdate").map((e) => e.newStatus || e.name);
  assert.deepEqual(order, ["bookingAccepted", "arrived", "cancelled"]);

  const over = await Booking.findById(booking.id).lean();
  assert.deepEqual([over.demo, over.cancelledBy, over.cancellationFee, over.driverId], [true, undefined, 0, undefined]);
  await until(nothingLeft, "the demo driver to be deleted");
});

test("after a pickup change the road stays clear of the old pickup", async () => {
  const at = (km, east = 0) => ({ lat: PICKUP[0] + km * 0.009, lng: PICKUP[1] + east * 0.009 });
  const old = at(0);
  // The stub's direct road runs straight through the old pickup.
  assert.equal((await roadPath(at(-2), at(1))).length, 2);
  const around = await roadPath(at(-2), at(1), old);
  assert.equal(around.length, 3, "goes round");
  assert.deepEqual([around[0], around.at(-1)], [at(-2), at(1)]);
  assert.equal((await roadPath(at(-2), at(0.05), old)).length, 2, "the next gate needs no detour");
});

test("a divided highway: the truck stops on its own side instead of driving past", async () => {
  const from = { lat: PICKUP[0] - 0.02, lng: PICKUP[1] };
  farSide = [PICKUP[1] + 0.00006, PICKUP[0]];
  besidePin = [{ distance: 6, location: farSide }, { distance: 7, location: [PICKUP[1] - 0.00007, PICKUP[0]] }];
  try {
    const road = await roadPath(from, { lat: PICKUP[0], lng: PICKUP[1] });
    assert.deepEqual(road, [from, { lat: PICKUP[0], lng: PICKUP[1] - 0.00007 }]);
  } finally {
    farSide = null;
    besidePin = [];
  }
});

test("missing roads leave the real driver search intact", async () => {
  routingOffline = true;
  const booking = await request();
  assert.equal((await demo(booking)).status, 503);
  assert.equal((await Booking.findById(booking.id)).status, "pending");
  assert.ok(await nothingLeft());
});

test("support calls work on a demo trip: pickup change, then cancelling", async () => {
  const booking = await request();
  await demo(booking);
  await until(() => locations().length, "the first position");
  const { sessionId } = await send("/voice/inbound/start", { phone: PHONE, interactionId: randomUUID() }, { auth: "start-secret" });
  const tool = (name, args) => send("/voice/inbound/tools/" + name, { sessionId, ...args });
  const thinks = async (action) => {
    const name = (await redis.keys(`${dbName}:voice:quote:*:${action}`))[0].slice(dbName.length + 1);
    await redis.set(name, JSON.stringify({ ...JSON.parse(await redis.get(name)), at: Date.now() - 5000 }), "EX", 60);
  };
  assert.equal((await tool("driver_location")).ok, true);
  const transfer = await tool("prepare_transfer", { target: "driver" });
  assert.equal(transfer.code, "demo_driver");
  // The code reaches the open booking screen the moment it is asked for.
  const verify = async (purpose) => {
    assert.equal((await tool(purpose + "_quote", { address: "Sai Hospital" })).code, "not_verified");
    const { code } = await until(() => events.find((e) => e.name === "supportCode" && e.purpose === purpose && e.code), "the code");
    assert.equal((await tool("verify_code", { code })).ok, true);
    await until(() => events.some((e) => e.name === "supportCode" && e.purpose === purpose && !e.code), "the code to be hidden");
  };
  await verify("pickup");

  assert.equal((await tool("pickup_quote", { address: "Sai Hospital" })).ok, true);
  await thinks("pickup");
  const changed = await tool("pickup_confirm", { confirmed: true });
  assert.equal(changed.ok, true, changed.message);
  // Speeding up shows the driver follows the new pickup, not the old one.
  process.env.DEMO_DRIVER_SPEED_MPS = "900";
  process.env.DEMO_DRIVER_WAIT_SECONDS = "60";
  const first = locations()[0];
  await until(() => locations().some(p => p.routeId !== first.routeId), "a new route");
  rider.emit("requestDriverLocation", first.driverId, first.routeId);
  const { route } = await until(() => locations().find(p => p.route), "rerouted geometry");
  assert.deepEqual(route.pickup, [PICKUP[0] + 0.009, PICKUP[1]]);
  assert.deepEqual(route.points.at(-1), route.pickup);
  await until(() => events.some((e) => e.newStatus === "arrived"), "arrival at the new pickup", 14000);
  assert.ok(Math.abs(locations().at(-1).latitude - (PICKUP[0] + 0.009)) < 0.0004);

  await verify("cancel");
  assert.equal((await tool("cancel_quote")).ok, true);
  await thinks("cancel");
  const cancelled = await tool("cancel_confirm", { confirmed: true });
  assert.equal(cancelled.ok, true, cancelled.message);
  await until(nothingLeft, "the demo driver to be deleted");
  const over = await Booking.findById(booking.id).lean();
  assert.deepEqual([over.status, over.cancelledBy, over.cancelSource, over.cancellationFee], ["cancelled", "customer", "voice", 0]);
});

test("only the customer can start one demo, and only while finding a driver", async () => {
  const booking = await request();
  const other = jwt.sign({ id: new mongoose.Types.ObjectId(), role: "user" }, process.env.JWT_SECRET);
  assert.equal((await demo(booking, { auth: other })).status, 404);
  const clicks = await Promise.all([demo(booking), demo(booking), demo(booking)]);
  assert.deepEqual(clicks.map((c) => c.status).sort(), [200, 409, 409]);
  assert.equal(await Driver.countDocuments(), 1);
  assert.equal((await demo(await request())).status, 409, "one demo at a time");
  // Cancelling in the app also removes the driver.
  assert.equal((await send(`/booking/${booking.id}/cancel`, {}, { method: "PUT" })).booking.cancelledBy, "customer");
  await until(nothingLeft, "the demo driver to be deleted");
  assert.equal((await demo(booking)).status, 409);
  assert.equal((await demo(await request({ offerExpiresAt: new Date(Date.now() - 1000) }))).status, 409);
  assert.equal((await demo(await request({ isScheduled: true, scheduledTime: new Date(Date.now() + 3600000) }))).status, 409);
  assert.ok(await nothingLeft());
});

test("a demo cut off by a restart is ended, and real trips are left alone", async () => {
  const booking = await request();
  await demo(booking);
  const real = await Driver.create({ name: "Real", licenseNumber: "DL-9", adminId: user.id });
  const trip = await request({ status: "accepted", driverId: real.id });
  await endInterruptedDemos();
  assert.equal((await Booking.findById(booking.id)).status, "cancelled");
  assert.equal((await Booking.findById(trip.id)).status, "accepted");
  assert.equal(await Driver.countDocuments(), 1);
  await real.deleteOne();
  await until(nothingLeft, "the demo driver to be deleted");
});
