// Run with node --test test/auth.test.js from server/ with local MongoDB and Redis.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { io as connect } from "socket.io-client";
import { initializeSocket, getIO } from "../src/services/socketService.js";
import { once } from "node:events";
import express from "express";
import mongoose from "mongoose";
import User, { ensureLoginIndexes } from "../src/models/User.js";
import Driver from "../src/models/Driver.js";
import auth from "../src/routes/auth.js";
import admin from "../src/routes/admin.js";
import bookings from "../src/routes/booking.js";
import drivers from "../src/routes/driver.js";
import { publishAvailability, withdrawAvailability } from "../src/services/nearbyDrivers.js";
import getRedisClient from "../src/redisClient.js";
import { signQuote } from "../src/services/fare.js";

const dbName = "shipgoods_test_" + randomUUID().replaceAll("-", "");
const uri = "mongodb://127.0.0.1:27017/" + dbName;
const password = "test-pass";
const customer = { name: "Test Customer", password };
let server, redis, base;
const quoteToken = (src, destn, vehicleType, price) =>
  signQuote({ src, destn, vehicleType, price, distanceKm: 9, durationSeconds: 900 });

before(async () => {
  process.env.JWT_SECRET = randomUUID();
  process.env.defaultPass = password;
  process.env.REDIS_URL = "redis://127.0.0.1:6379";
  redis = getRedisClient();
  redis.options.keyPrefix = dbName + ":";
  await redis.ping();

  const client = await mongoose.mongo.MongoClient.connect(uri);
  try {
    await client.db().collection("users").createIndex({ email: 1 }, { unique: true });
  } finally {
    await client.close();
  }
  await mongoose.connect(uri);
  await User.create({ name: "Existing admin", email: "admin@example.org", phone: "+12025550100", phoneLogin: true, password, role: "admin" });
  await ensureLoginIndexes();
  await ensureLoginIndexes();

  const app = express();
  app.use(express.json());
  app.use("/api", auth, admin, bookings, drivers);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + server.address().port + "/api";
});

after(async () => {
  const io = getIO();
  if (io) {
    const adapter = io.of("/").adapter;
    await io.close();
    adapter.pubClient.disconnect();
    adapter.subClient.disconnect();
  } else server?.close();
  if (redis?.status === "ready") {
    await redis.del("throttle:signup:127.0.0.1", "throttle:login:127.0.0.1");
  }
  redis?.disconnect();
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function request(path, status, body, token, method = body ? "POST" : "GET") {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, status, path + " " + (data.message || ""));
  return data;
}

test("multiple email-free accounts, normalized login, JWT and customer bookings", async () => {
  await request("/auth/signup", 201, { ...customer, phone: "98765 43210", role: "admin" });
  await request("/auth/signup", 201, { ...customer, phone: "9876543211", email: " " });
  const login = await request("/auth/login", 200, { phone: "+91-9876543210", password });
  assert.equal(login.role, "user");
  const me = await request("/auth/me", 200, undefined, login.token);
  assert.equal(me.phone, "+919876543210");
  assert.equal(me.id, login.id);
  assert.ok(!("email" in me) && !("password" in me));
  assert.deepEqual(await request("/bookings", 200, undefined, login.token), []);
  await request("/auth/login", 401, { phone: "9876543210", password: "wrong" });
  const duplicate = await request("/auth/signup", 409, { ...customer, phone: "919876543210" });
  assert.equal(duplicate.field, "phone");
  await request("/user/" + me.id, 409, { phone: "9876543211" }, login.token, "PUT");
  await request("/user/" + me.id, 200, { phone: "9876543212" }, login.token, "PUT");
  await request("/auth/login", 401, { phone: "9876543210", password });
  await request("/auth/login", 200, { phone: "9876543212", password });
});

test("admins see who logged in and when; others cannot", async () => {
  const phone = "9876543230";
  await User.create({ name: "Login Watcher", password, phone: "+91" + phone, phoneLogin: true });
  const admin = await request("/auth/login", 200, { phone: "+12025550100", password });
  const find = async () => (await request("/admin/users", 200, undefined, admin.token)).users.find((u) => u.name === "Login Watcher");
  await request("/auth/login", 401, { phone, password: "wrong" });
  assert.equal((await find()).lastLoginAt, undefined);
  const login = await request("/auth/login", 200, { phone, password });
  const seen = await find();
  assert.ok(Date.now() - new Date(seen.lastLoginAt) < 10000);
  assert.deepEqual(Object.keys(seen).sort(), ["_id", "joinedAt", "lastLoginAt", "name", "role"]);
  const response = await fetch(base + "/admin/users", { headers: { Authorization: "Bearer " + login.token } });
  assert.equal(response.status, 403);
});

test("optional email is stored, validated and unique but cannot be used to sign in", async () => {
  const email = "optional@example.org";
  await request("/auth/signup", 201, { ...customer, phone: "9876543213", email: " Optional@example.org " });
  const duplicate = await request("/auth/signup", 409, { ...customer, phone: "9876543214", email });
  assert.equal(duplicate.field, "email");
  await request("/auth/signup", 201, { ...customer, phone: "9876543214" });
  await request("/auth/login", 400, { email, password });
  const byPhone = await request("/auth/login", 200, { phone: "9876543213", password });
  assert.equal((await request("/auth/me", 200, undefined, byPhone.token)).email, email);
});

test("reject missing or malformed credentials", async () => {
  await request("/auth/signup", 400, { ...customer, email: "only@example.org" });
  await request("/auth/signup", 400, { ...customer, phone: "abc9876543210" });
  await request("/auth/signup", 400, { ...customer, phone: "9876543215", email: "bad" });
  await request("/auth/signup", 400, { ...customer, phone: "9876543215", password: "tiny" });
  await request("/auth/login", 400, { phone: "123", password });
  await request("/auth/login", 400, { phone: "9876543215" });
});

test("legacy email accounts and pickup-only contacts remain separate", async () => {
  const email = "legacy@example.org";
  const phone = "+919876543216";
  const legacy = await User.create({ ...customer, email, phone });
  await request("/auth/login", 401, { phone, password });
  await request("/auth/login", 400, { email, password });
  const admin = await request("/auth/login", 200, { phone: "+12025550100", password });
  await request("/user/" + legacy.id, 200, { phone }, admin.token, "PUT");
  assert.equal((await request("/auth/login", 200, { phone, password })).id, legacy.id);
});

test("admin and driver logins require phones, driver email is optional", async () => {
  await request("/auth/login", 400, { email: "admin@example.org", password });
  const { token, role } = await request("/auth/login", 200, { phone: "+12025550100", password });
  assert.equal(role, "admin");
  const driver = { name: "Driver", licenseNumber: "DL-test" };
  await request("/admin/add-drivers", 400, { ...driver, email: "driver@example.org" }, token);
  for (const contact of [{ phone: "9876543217" }, { phone: "9876543218", email: "driver@example.org" }]) {
    await request("/admin/add-drivers", 201, { ...driver, ...contact }, token);
    const login = await request("/auth/login", 200, { phone: contact.phone, password });
    assert.equal(login.role, "driver");
    const me = await request("/auth/me", 200, undefined, login.token);
    assert.equal(login.id, me.driverInfo._id);
  }
  await request("/admin/add-drivers", 409, { ...driver, phone: "+919876543217" }, token);
  assert.equal(await Driver.countDocuments(), 2);
});

test("vehicle availability, schedule validation and owner-only pending cancellation", async () => {
  const { default: Vehicle } = await import("../src/models/Vehicle.js");
  const { default: Booking } = await import("../src/models/Booking.js");
  const { default: jwt } = await import("jsonwebtoken");
  const account = () => {
    const id = String(new mongoose.Types.ObjectId());
    return { id, token: jwt.sign({ id, role: "user" }, process.env.JWT_SECRET) };
  };
  const owner = account();
  const other = account();
  const vehicle = await Vehicle.create({ type: "truck", numberPlate: "TEST01", model: "Test", adminId: owner.id });
  await Driver.init();
  const driver = await Driver.create({
    name: "Test driver", licenseNumber: "DL-booking", adminId: owner.id, vehicleId: vehicle.id,
    currentLocation: { type: "Point", coordinates: [77.44, 28.66] },
  });
  const trip = { src: { coordinates: [28.66, 77.44] }, destn: { coordinates: [28.71, 77.5] }, price: 1, vehicleType: "truck",
    quoteToken: quoteToken([28.66, 77.44], [28.71, 77.5], "truck", 700) };
  const create = (status, fields) => request("/booking/create", status, { ...trip, ...fields }, owner.token);
  await create(400, { isScheduled: true, scheduledTime: "2000-01-01" });
  await create(409, { vehicleType: "car", quoteToken: quoteToken([28.66, 77.44], [28.71, 77.5], "car", 700) });
  const nearby = () => request("/nearby-drivers", 200, {
    startLocation: { latitude: 28.66, longitude: 77.44 },
  }, owner.token);
  await create(409, {});
  assert.deepEqual(await nearby(), []);
  await publishAvailability(driver.id, "first", 28.66, 77.44);
  await publishAvailability(driver.id, "second", 28.66, 77.44);
  await withdrawAvailability(driver.id, "first");
  const [match] = await nearby();
  assert.equal(match.vehicleDetails.type, "truck");
  assert.equal(match.dist.calculated, 0);
  assert.equal(match.availabilitySocketId, undefined);
  await withdrawAvailability(driver.id, "second");
  assert.deepEqual(await nearby(), []);
  await publishAvailability(driver.id, "second", 28.66, 77.44);
  await Driver.updateOne({ _id: driver.id }, { availableUntil: new Date(0) });
  await create(409, {});
  await publishAvailability(driver.id, "second", 28.96, 77.44);
  assert.deepEqual(await nearby(), []);
  await Driver.updateOne({ _id: driver.id }, { demo: "filler" });
  assert.equal(await publishAvailability(driver.id, "second", 28.66, 77.44), false);
  await Driver.updateOne({ _id: driver.id }, { $unset: { demo: 1 } });
  for (const prefix of ["SEED-", "CABSEED-"]) {
    await Driver.updateOne({ _id: driver.id }, {
      licenseNumber: prefix + "DL-123", availableUntil: new Date(Date.now() + 45000),
      "currentLocation.coordinates": [77.44, 28.66],
    });
    assert.equal(await publishAvailability(driver.id, "second", 28.66, 77.44), false);
    assert.deepEqual(await nearby(), []);
    await create(409, {});
  }
  await Driver.updateOne({ _id: driver.id }, { licenseNumber: "DL-booking" });
  await publishAvailability(driver.id, "second", 28.66, 77.44);
  await create(409, { vehicleType: "car" });
  await create(409, { quoteToken: "made-up" });
  await create(409, { destn: { coordinates: [28.72, 77.5] } });
  const { booking } = await create(201, {});
  assert.equal(booking.price, 700, "the browser's price is ignored");
  assert.equal(booking.vehicleType, "truck");
  const driverToken = jwt.sign({ id: other.id, role: "driver", driverId: driver.id }, process.env.JWT_SECRET);
  const pending = async () => (await request("/booking/pending", 200, undefined, driverToken)).bookings;
  assert.equal((await pending())[0]._id, booking._id);
  await Vehicle.findByIdAndUpdate(vehicle.id, { type: "car" });
  assert.deepEqual(await pending(), []);
  await request("/booking/accept", 400, { bookingId: booking._id }, driverToken);
  await Vehicle.findByIdAndUpdate(vehicle.id, { type: "truck" });
  const cancel = (id, token, status) => request("/booking/" + id + "/cancel", status, {}, token, "PUT");
  await cancel(booking._id, other.token, 409);
  assert.equal((await cancel(booking._id, owner.token, 200)).booking.status, "cancelled");
  await cancel(booking._id, owner.token, 409);
  const scheduled = await create(201, { isScheduled: true, scheduledTime: new Date(Date.now() + 3600000) });
  const id = scheduled.booking._id;
  await publishAvailability(driver.id, "second", 28.96, 77.44);
  await request("/booking/accept", 409, { bookingId: id }, driverToken);
  await publishAvailability(driver.id, "second", 28.66, 77.44);
  await request("/booking/accept", 200, { bookingId: id }, driverToken);
  assert.equal(await redis.get("driverAssignedToUser:" + driver.id), null);
  await request("/booking/" + id + "/start", 409, {}, driverToken);
  await Booking.findByIdAndUpdate(id, { scheduledTime: new Date(Date.now() - 60000) });
  await request("/booking/" + id + "/start", 200, {}, driverToken);
  assert.equal(await redis.get("driverAssignedToUser:" + driver.id), owner.id);
  assert.deepEqual(await nearby(), []);
  await request("/booking/update-status/" + id, 200, { status: "completed" }, driverToken, "PUT");
  assert.equal(await redis.get("driverAssignedToUser:" + driver.id), null);
});

test("driver GPS controls discovery, live offers, disconnects and active trip exclusion", async t => {
  const { default: Vehicle } = await import("../src/models/Vehicle.js");
  const { default: jwt } = await import("jsonwebtoken");
  initializeSocket(server, redis);
  const owner = await User.create({ ...customer, email: "socket@example.org" });
  const token = jwt.sign({ id: owner.id, role: "user" }, process.env.JWT_SECRET);
  const vehicle = await Vehicle.create({ type: "truck", numberPlate: "TEST02", model: "Box", adminId: owner.id });
  const driver = await Driver.create({
    name: "GPS test", licenseNumber: "DL-socket", adminId: owner.id, vehicleId: vehicle.id,
  });
  const account = await User.create({ ...customer, email: "driver-socket@example.org", role: "driver", driverId: driver.id });
  const driverToken = jwt.sign({ id: account.id, role: "driver", driverId: driver.id }, process.env.JWT_SECRET);
  const socket = connect(new URL(base).origin, {
    transports: ["websocket"], auth: { token: driverToken }, autoConnect: false, reconnection: false,
  });
  t.after(() => socket.disconnect());
  const startLocation = { latitude: 24.68012, longitude: 83.06021 };
  const nearby = () => request("/nearby-drivers", 200, { startLocation }, token);
  async function goOnline() {
    const connected = once(socket, "connect", { signal: AbortSignal.timeout(3000) });
    socket.connect();
    await connected;
    const ready = await socket.timeout(3000).emitWithAck("driverReady", startLocation);
    assert.equal(ready, true);
  }
  await goOnline();
  assert.equal((await nearby())[0]._id, driver.id);
  socket.disconnect();
  for (let i = 0; i < 30 && (await nearby()).length; i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(await nearby(), []);
  const summary = () => request("/nearby-drivers", 200, { startLocation, includeOffline: true }, token);
  assert.deepEqual(await summary(), {
    online: [],
    offline: [{ offline: true, vehicleDetails: { type: "truck" }, currentLocation: { coordinates: [83.06, 24.68] } }],
  });
  await Driver.updateOne({ _id: driver.id }, { lastOnlineAt: new Date(0) });
  assert.deepEqual((await summary()).offline, []);

  const queue = async () => (await request("/booking/create", 201, {
    src: { coordinates: [24.68, 83.06] }, destn: { coordinates: [24.71, 83.08] },
    vehicleType: "truck", waitForDriver: true, quoteToken: quoteToken([24.68, 83.06], [24.71, 83.08], "truck", 500),
  }, token)).booking;
  const pending = async () => (await request("/booking/pending", 200, undefined, driverToken)).bookings;
  const { default: Booking } = await import("../src/models/Booking.js");
  const cancelled = await queue();
  await request("/booking/" + cancelled._id + "/cancel", 200, {}, token, "PUT");
  const expired = await queue();
  await Booking.updateOne({ _id: expired._id }, { offerExpiresAt: new Date(0) });
  assert.equal((await request("/booking/" + expired._id, 200, undefined, token)).booking.status, "expired");
  const queued = await queue();
  assert.equal(queued.status, "pending");
  assert.ok(Date.parse(queued.offerExpiresAt) > Date.now());
  assert.deepEqual(await pending(), []);
  await goOnline();
  assert.deepEqual((await summary()).offline, []);
  assert.deepEqual((await pending()).map(item => item._id), [queued._id]);
  await request("/booking/accept", 409, { bookingId: expired._id }, driverToken);
  await request("/booking/accept", 200, { bookingId: queued._id }, driverToken);
  assert.equal((await request("/booking/" + queued._id, 200, undefined, token)).booking.status, "accepted");
  assert.deepEqual(await summary(), { online: [], offline: [] });
  await request("/booking/update-status/" + queued._id, 200, { status: "completed" }, driverToken, "PUT");
  assert.equal(await socket.timeout(3000).emitWithAck("driverReady", startLocation), true);
  const offered = once(socket, "pickupRequested", { signal: AbortSignal.timeout(3000) });
  const { booking } = await request("/booking/create", 201, {
    src: { coordinates: [24.68, 83.06] }, destn: { coordinates: [24.71, 83.08] }, vehicleType: "truck", quoteToken: quoteToken([24.68, 83.06], [24.71, 83.08], "truck", 500),
  }, token);
  assert.equal((await offered)[0]._id, booking._id);
  await request("/booking/accept", 200, { bookingId: booking._id }, driverToken);
  assert.deepEqual(await nearby(), []);
  assert.equal(await socket.timeout(3000).emitWithAck("driverReady", startLocation), false);
  await request("/booking/update-status/" + booking._id, 200, { status: "completed" }, driverToken, "PUT");
  assert.deepEqual(await nearby(), []);
});
