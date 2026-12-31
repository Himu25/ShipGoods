// The inbound support line and the rules behind it. Runs on local MongoDB and
// Redis; Google, OSRM and Stripe are replaced with fakes.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import crypto, { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import Booking from "../src/models/Booking.js";
import CallbackRequest from "../src/models/CallbackRequest.js";
import Driver from "../src/models/Driver.js";
import InboundCall from "../src/models/InboundCall.js";
import User from "../src/models/User.js";
import Vehicle from "../src/models/Vehicle.js";
import bookings from "../src/routes/booking.js";
import payments from "../src/routes/payment.js";
import placesRoute from "../src/routes/places.js";
import price from "../src/routes/price.js";
import support from "../src/routes/support.js";
import voice, { WEBHOOK_PATH } from "../src/routes/voiceInbound.js";
import getRedisClient from "../src/redisClient.js";
import { indiaHour, isNight, priceFor } from "../src/services/fare.js";
import { setStripe } from "../src/services/payments.js";
import { chooseBooking } from "../src/services/voice/calls.js";
import { runChecks } from "../src/services/voice/checks.js";
import { spokenDistance } from "../src/services/voice/spokenHindi.js";

const dbName = "shipgoods_test_" + randomUUID().replaceAll("-", "");
const PICKUP = [28.63, 77.21];
const DROP = [28.7, 77.3];
const PHONE = "+919800000001";
const realFetch = globalThis.fetch;
let server, base, redis, user, driver, vehicle, userToken, driverToken, adminToken, places, intents;

// 0.009 degrees of latitude is about 1 km.
const north = (km) => ({ latitude: PICKUP[0] + km * 0.009, longitude: PICKUP[1] });
const place = (name, km) => ({ displayName: { text: name }, formattedAddress: name + ", New Delhi", location: north(km) });

before(async () => {
  Object.assign(process.env, {
    JWT_SECRET: randomUUID(), REDIS_URL: "redis://127.0.0.1:6379", GOOGLE_MAPS_API_KEY: "test", WEATHER_API_KEY: "",
    VOICE_START_SECRET: "start-secret", SARVAM_WEBHOOK_SECRET: "whsec_test", SARVAM_AGENT_PHONE_NUMBER: "+911100000000",
    SUPPORT_PHONE_NUMBER: "", VOICE_DISABLED_TOOLS: "",
  });
  redis = getRedisClient();
  redis.options.keyPrefix = dbName + ":";
  await mongoose.connect("mongodb://127.0.0.1:27017/" + dbName);
  await InboundCall.init();
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
    if (target.includes("places:searchText")) return Response.json({ places });
    if (target.includes("project-osrm")) {
      return Response.json({ code: "Ok", routes: [{ distance: 10000, duration: 1200, geometry: { coordinates: [[77.21, 28.63], [77.3, 28.7]] } }] });
    }
    return new Response("offline", { status: 503 });
  };
  setStripe({ paymentIntents: {
    create: async (intent) => (intents.pi_new = { id: "pi_new", client_secret: "secret", status: "requires_payment_method", ...intent }),
    retrieve: async (id) => {
      if (intents[id]) return intents[id];
      throw Object.assign(new Error("No such intent"), { type: "StripeInvalidRequestError" });
    },
  } });

  const app = express();
  app.use(express.json({ verify: (req, res, body) => { if (req.originalUrl === WEBHOOK_PATH) req.rawBody = body; } }));
  app.use("/api", placesRoute, price, bookings, payments, support, voice);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + server.address().port + "/api";

  const token = (id, role, extra) => jwt.sign({ id, role, ...extra }, process.env.JWT_SECRET);
  const admin = new mongoose.Types.ObjectId();
  user = await User.create({ name: "Asha Rao", phone: PHONE, phoneLogin: true, password: "secret1" });
  vehicle = await Vehicle.create({ type: "truck", numberPlate: "DL1CAB1234", model: "Ace", adminId: admin });
  driver = await Driver.create({ name: "Mahesh Kumar", licenseNumber: "DL-1", adminId: admin, vehicleId: vehicle.id });
  await User.create({ name: "Mahesh", phone: "+919800000002", phoneLogin: true, password: "secret1", role: "driver", driverId: driver.id });
  userToken = token(user.id, "user");
  driverToken = token("d", "driver", { driverId: driver.id });
  adminToken = token(String(admin), "admin");
});

after(async () => {
  globalThis.fetch = realFetch;
  server?.close();
  const keys = await redis.keys(dbName + ":*");
  if (keys.length) await redis.del(keys.map((key) => key.slice(dbName.length + 1)));
  redis.disconnect();
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  places = [];
  intents = {};
  await Promise.all([Booking.deleteMany(), InboundCall.deleteMany(), CallbackRequest.deleteMany()]);
  const keys = await redis.keys(dbName + ":[vst]*");
  if (keys.length) await redis.del(keys.map((key) => key.slice(dbName.length + 1)));
});

async function send(path, { token, body, method = body ? "POST" : "GET", headers } = {}) {
  const res = await realFetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}
const book = (status = "accepted", extra = {}) => Booking.create({
  userId: user.id, status, price: 680, distance: 10, duration: 1200, vehicleType: "truck",
  src: { type: "Point", coordinates: PICKUP }, destn: { type: "Point", coordinates: DROP },
  srcText: "Metro Gate 5, Delhi", destnText: "Karol Bagh, Delhi",
  offerExpiresAt: new Date(Date.now() + 60000),
  ...(status !== "pending" && { driverId: driver.id, vehicleId: vehicle.id, startedAt: new Date() }), ...extra,
});
const start = (phone = PHONE, interactionId = randomUUID()) =>
  send("/voice/inbound/start", { token: "start-secret", body: { phone, interactionId } });
const tool = (sessionId, name, args) => send("/voice/inbound/tools/" + name, { body: { sessionId, ...args } });
/** The code on the booking screen now. */
async function codeFor(sessionId, purpose) {
  const { bookingId } = await InboundCall.findOne({ sessionId }).lean();
  const { booking } = await send("/booking/" + bookingId, { token: userToken });
  return booking.support.codes.find((c) => c.purpose === purpose);
}
/** Reads the code off the booking screen and gives it. */
const giveCode = async (sessionId, purpose) => tool(sessionId, "verify_code", { code: (await codeFor(sessionId, purpose)).code });
/** Finds a place and agrees to it, so the location code is on the screen. */
async function agreePlace(sessionId, address) {
  const quote = await tool(sessionId, "pickup_quote", { address });
  assert.equal(quote.ok, true, quote.message);
  await customerThinks("pickup");
  return tool(sessionId, "pickup_confirm");
}
/** Skips the pause a real customer needs to hear a place and answer. */
async function customerThinks(action) {
  const [key] = await redis.keys(`${dbName}:voice:quote:*:${action}`);
  const name = key.slice(dbName.length + 1);
  await redis.set(name, JSON.stringify({ ...JSON.parse(await redis.get(name)), at: Date.now() - 5000 }), "EX", 60);
}
const minutesAgo = (n) => new Date(Date.now() - n * 60000);

test("the line opens on acceptance and closes on collection", async () => {
  assert.equal((await send("/voice/inbound/start", { token: "wrong", body: { phone: PHONE } })).status, 401);
  assert.equal((await start("+919999999999")).callerStatus, "unknown_number");
  assert.equal((await start()).callerStatus, "no_active_booking");
  const booking = await book("pending");
  const early = await start();
  assert.equal(early.callerStatus, "finding_driver");
  assert.match(early.openingLine, /ड्राइवर ढूँढा जा रहा है/);
  assert.equal((await tool(early.sessionId, "policy_answer", { question: "fare" })).code, "not_allowed");
  for (const status of ["accepted", "arrived"]) {
    await Booking.updateOne({ _id: booking.id }, { status, driverId: driver.id, vehicleId: vehicle.id });
    assert.equal((await start(status === "arrived" ? "09800000001" : PHONE)).callerStatus, "one_booking");
  }
  const { sessionId } = await start();
  await Booking.updateOne({ _id: booking.id }, { status: "collected" });
  assert.equal((await tool(sessionId, "trip_status")).code, "line_closed", "closes mid-call too");
  assert.equal((await tool(sessionId, "prepare_transfer", { target: "driver" })).code, "line_closed");
  assert.equal((await start()).callerStatus, "trip_started");
});

test("three calls per booking, and a retried start is not a new call", async () => {
  await book();
  await start(PHONE, "same");
  assert.equal((await start(PHONE, "same")).callerStatus, "one_booking");
  await start();
  await start();
  assert.equal(await InboundCall.countDocuments(), 3);
  assert.equal((await start()).callerStatus, "call_limit");
});

test("codes stay hidden until asked for, one per purpose, and only the customer sees them", async () => {
  const booking = await book("pending");
  const view = async (token) => (await send("/booking/" + booking.id, { token })).booking;
  assert.equal((await view(userToken)).support, undefined);
  await Booking.updateOne({ _id: booking.id }, { status: "accepted", driverId: driver.id });
  assert.deepEqual((await view(userToken)).support, { phone: "+911100000000", codes: [] });

  const { sessionId } = await start();
  assert.match((await tool(sessionId, "booking_details")).message, /Cancelling now would be free/, "the fee needs no code");
  assert.deepEqual((await view(userToken)).support.codes, []);
  assert.match((await tool(sessionId, "cancel_quote")).message, /it is free.*cancellation code/s);
  places = [place("Sai Hospital", 1)];
  const quote = await tool(sessionId, "pickup_quote", { address: "Sai" });
  assert.match(quote.message, /Say nothing about the fare or a code yet/);
  assert.equal(await codeFor(sessionId, "pickup"), undefined, "the place comes first");
  assert.equal((await tool(sessionId, "pickup_confirm")).code, "ask_first");
  await customerThinks("pickup");
  assert.match((await tool(sessionId, "pickup_confirm")).message, /fare stays the same.*location code/s);
  const { codes } = (await view(userToken)).support;
  assert.deepEqual(codes.map((c) => c.purpose), ["cancel", "pickup"]);
  assert.notEqual(codes[0].code, codes[1].code);
  assert.deepEqual(codes.map((c) => c.detail), ["Cancels this booking for free", "Moves pickup to Sai Hospital, New Delhi. Fare ₹680"]);
  assert.equal((await view(driverToken)).support, undefined);

  // The location code moves the pickup and never cancels.
  assert.match((await tool(sessionId, "verify_code", { code: codes[1].code })).message, /^The pickup is changed to Sai Hospital/);
  assert.equal((await Booking.findById(booking.id)).status, "accepted");
  assert.deepEqual((await view(userToken)).support.codes, [codes[0]]);
  await Booking.updateOne({ _id: booking.id }, { status: "collected" });
  assert.equal((await view(userToken)).support, undefined);
});

test("answers live questions and connects the driver without speaking the number", async () => {
  await book();
  const { sessionId } = await start();
  const status = await tool(sessionId, "trip_status");
  assert.match(status.message, /Mahesh/);
  assert.match(status.message, /DL1CAB1234/);
  assert.match((await tool(sessionId, "booking_details")).message, /750 kg.*₹680/s);
  assert.equal((await tool(sessionId, "driver_location")).code, "no_live_location", "no guessing");
  const transfer = await tool(sessionId, "prepare_transfer", { target: "driver" });
  assert.equal(transfer.transferTo, "+919800000002");
  assert.ok(!transfer.message.includes("98000"));
  const [call] = await InboundCall.find().lean();
  assert.ok(!JSON.stringify(call.toolCalls).includes("98000"));
  assert.equal((await tool("x".repeat(32), "trip_status")).status, 401);
});

test("several bookings: the agent must ask which one", async () => {
  await book();
  await book("accepted", { srcText: "Second place, Delhi" });
  const { sessionId, callerStatus } = await start();
  assert.equal(callerStatus, "several_bookings");
  assert.equal((await tool(sessionId, "trip_status")).code, "choose_booking");
  assert.match((await tool(sessionId, "list_bookings")).message, /Booking 1: .*Second place.*Booking 2/s);
  assert.equal((await tool(sessionId, "select_booking", { number: 3 })).code, "bad_choice");
  assert.equal((await tool(sessionId, "select_booking", { number: "2" })).ok, true);
  assert.match((await tool(sessionId, "booking_details")).message, /Metro Gate 5/);
});

test("cancel by phone: the code is the yes", async () => {
  const booking = await book();
  const { sessionId } = await start();
  assert.match((await tool(sessionId, "cancel_quote")).message, /it is free.*Nothing is cancelled yet/s);
  await redis.set(`support:otp:${booking.id}:cancel`, JSON.stringify({ code: "4821" }), "EX", 60);
  assert.equal((await tool(sessionId, "verify_code", { code: "0000" })).code, "wrong_code");
  assert.match((await tool(sessionId, "cancel_confirm")).message, /Nothing is cancelled yet/, "a yes alone cancels nothing");
  assert.equal((await Booking.findById(booking.id)).status, "accepted");
  // The platform repeats a tool when the caller talks over it.
  const code = "४ 8 2 1";
  const answers = await Promise.all([tool(sessionId, "verify_code", { code }), tool(sessionId, "verify_code", { code })]);
  answers.push(await tool(sessionId, "verify_code", { code }), await tool(sessionId, "cancel_confirm"));
  for (const answer of answers) assert.match(answer.message, /^The booking is cancelled/);
  const saved = await Booking.findById(booking.id);
  assert.deepEqual([saved.status, saved.cancellationFee, saved.cancelSource], ["cancelled", 0, "voice"]);
  assert.ok(!JSON.stringify(await InboundCall.find().lean()).includes("4821"));
});

test("a code never agrees to a fee the customer didn't hear", async () => {
  const booking = await book("arrived", { arrivedTime: minutesAgo(4) });
  const { sessionId } = await start();
  await tool(sessionId, "cancel_quote");
  await Booking.updateOne({ _id: booking.id }, { arrivedTime: minutesAgo(6) });
  const refused = await giveCode(sessionId, "cancel");
  assert.equal(refused.code, "fee_changed");
  assert.match(refused.message, /^FAILED: the booking is NOT cancelled.*₹50/);
  assert.match((await tool(sessionId, "cancel_quote")).message, /the fee is ₹50/);
  assert.equal((await codeFor(sessionId, "cancel")).detail, "Cancels this booking. Fee ₹50");
  assert.match((await giveCode(sessionId, "cancel")).message, /cancelled\. Fee: ₹50/);
});

test("cancelling one booking says nothing about the caller's other booking", async () => {
  await book();
  const { _id, ...copy } = await Booking.findOne().lean();
  await Booking.create({ ...copy, createdAt: new Date(Date.now() + 1000) });
  const { sessionId } = await start();
  await tool(sessionId, "select_booking", { number: 1 });
  await tool(sessionId, "cancel_quote");
  const { code } = await codeFor(sessionId, "cancel");
  assert.equal((await tool(sessionId, "verify_code", { code })).ok, true);
  assert.equal(await Booking.countDocuments({ status: "cancelled" }), 1);

  const other = await Booking.findOne({ status: "accepted" });
  await chooseBooking(await InboundCall.findOne({ sessionId }), other._id);
  assert.equal((await tool(sessionId, "verify_code", { code })).code, "wrong_code", "it needs its own code");
  assert.equal((await Booking.findById(other._id)).status, "accepted");
});

test("wrong codes lock the caller out", async () => {
  const booking = await book();
  const { sessionId } = await start();
  await tool(sessionId, "cancel_quote");
  await redis.set(`support:otp:${booking.id}:cancel`, JSON.stringify({ code: "4821" }), "EX", 60);
  for (let i = 0; i < 5; i++) await tool(sessionId, "verify_code", { code: "1111" });
  assert.equal((await tool(sessionId, "verify_code", { code: "4821" })).code, "locked");
});

test("the fee applies only after the driver has arrived and waited 5 minutes", async () => {
  const put = (id, body) => send(`/booking/${id}/cancel`, { token: userToken, method: "PUT", body: body || {} });
  const quote = async (id) => (await send(`/booking/${id}/cancel-quote`, { token: userToken })).fee;
  const onWay = await book("accepted", { startedAt: minutesAgo(60) });
  assert.equal(await quote(onWay.id), 0);
  assert.equal((await put(onWay.id)).status, 200);
  const justArrived = await book("arrived", { arrivedTime: minutesAgo(4) });
  assert.equal(await quote(justArrived.id), 0);
  const waited = await book("arrived", { arrivedTime: minutesAgo(6) });
  assert.equal(await quote(waited.id), 50);
  const refused = await put(waited.id);
  assert.deepEqual([refused.status, refused.code, refused.fee], [409, "fee_changed", 50]);
  assert.equal((await put(waited.id, { acceptedFee: 50 })).booking.cancellationFee, 50);
  assert.equal((await put((await book("collected")).id)).status, 409);
});

test("driver no-show needs the full wait, and marking arrived again doesn't restart it", async () => {
  const update = (id, body) => send("/booking/update-status/" + id, { token: driverToken, method: "PUT", body });
  const early = await book("arrived", { arrivedTime: minutesAgo(2) });
  assert.equal((await update(early.id, { status: "cancelled", noShow: true })).code, "wait_longer");
  await Booking.updateOne({ _id: early.id }, { arrivedTime: minutesAgo(6) });
  await update(early.id, { status: "arrived" });
  const { booking } = await update(early.id, { status: "cancelled", noShow: true });
  assert.deepEqual([booking.status, booking.noShow, booking.cancellationFee], ["cancelled", true, 50]);
});

test("pickup change: confirmed on the map, within 2 km, once per booking, before arrival", async () => {
  const booking = await book();
  const { sessionId } = await start();
  const quote = (address) => tool(sessionId, "pickup_quote", { address });

  assert.equal((await quote("Nowhere at all")).code, "place_not_found");
  places = [place("Agra Fort", 100)];
  assert.equal((await quote("Agra Fort")).code, "too_far");
  places = [place("Metro Gate 6 far away", 40), place("Metro Gate 6", 1.5)];
  const near = await quote("gate 6");
  assert.match(near.message, /Metro Gate 6, New Delhi, 1\.5 km/, "the match in range wins");
  assert.deepEqual((await Booking.findById(booking.id)).src.coordinates, PICKUP, "a quote changes nothing");
  await customerThinks("pickup");
  await tool(sessionId, "pickup_confirm");
  assert.deepEqual((await Booking.findById(booking.id)).src.coordinates, PICKUP, "nor does a yes without the code");
  // Another place makes the code for the first one useless.
  const old = await codeFor(sessionId, "pickup");
  await quote("gate 6");
  assert.equal(await codeFor(sessionId, "pickup"), undefined);
  assert.equal((await tool(sessionId, "verify_code", { code: old.code })).code, "wrong_code");
  await customerThinks("pickup");
  await tool(sessionId, "pickup_confirm");
  assert.equal((await giveCode(sessionId, "pickup")).ok, true);
  const moved = await Booking.findById(booking.id);
  assert.equal(moved.srcText, "Metro Gate 6, New Delhi");
  assert.deepEqual([...moved.originalPickup], PICKUP);

  assert.equal((await tool(sessionId, "pickup_confirm")).ok, true, "a repeated yes hears that it is done");
  places = [place("Metro Gate 7", 1)];
  const again = await quote("gate 7");
  assert.equal(again.code, "already_moved", "only one change per booking");
  assert.match((await tool(sessionId, "booking_details")).message, /already changed once/);
  assert.deepEqual((await Booking.findById(booking.id)).src.coordinates, moved.src.coordinates);
  await booking.deleteOne();

  const late = await book();
  const call = await start();
  await agreePlace(call.sessionId, "gate 7");
  const { code } = await codeFor(call.sessionId, "pickup");
  await Booking.updateOne({ _id: late.id }, { status: "arrived", arrivedTime: new Date() });
  assert.match((await tool(call.sessionId, "verify_code", { code })).message, /^FAILED: the pickup is NOT changed/, "driver arrived in between");
  assert.equal((await tool(call.sessionId, "pickup_quote", { address: "gate 7" })).code, "too_late");
});

test("a half-said place is named in full with a landmark beside it", async () => {
  await book();
  const { sessionId } = await start();
  places = [place("Sai Hospital", 1)];
  const nearby = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url).includes("searchNearby")
    ? Response.json({ places: [
      { displayName: { text: "Sai Hospital Canteen" }, types: ["hindu_temple"] },
      { displayName: { text: "Rashtriya Bags" }, types: ["store"] },
      { displayName: { text: "Student" }, types: ["school"] },
      { displayName: { text: "Somnath Mandir" }, types: ["hindu_temple"] },
    ] }) : nearby(url, options);
  try {
    assert.match((await tool(sessionId, "pickup_quote", { address: "sai" })).message, /do they mean Sai Hospital, the one near Somnath Mandir\?/);
  } finally {
    globalThis.fetch = nearby;
  }
  assert.match((await tool(sessionId, "pickup_quote", { address: "sai" })).message, /Sai Hospital, the one in New Delhi/, "else its area");
});

test("toll: a real amount for cars, honest about other vehicles, never guessed", async () => {
  const booking = await book("accepted", { vehicleType: "car" });
  const { sessionId } = await start();
  assert.equal((await tool(sessionId, "toll_estimate")).code, "toll_unavailable");
  const offline = globalThis.fetch;
  let lookups = 0;
  globalThis.fetch = (url, options) => String(url).includes("computeRoutes")
    ? (lookups++, Response.json({ routes: [{ travelAdvisory: { tollInfo: { estimatedPrice: [{ currencyCode: "INR", units: "155" }] } } }] }))
    : offline(url, options);
  try {
    assert.match((await tool(sessionId, "toll_estimate")).message, /about ₹155 for a car with FASTag\. It is/);
    await Booking.updateOne({ _id: booking.id }, { vehicleType: "truck" });
    assert.match((await tool(sessionId, "toll_estimate")).message, /A truck usually pays more/);
    assert.equal(lookups, 1, "the same trip is looked up once");
  } finally {
    globalThis.fetch = offline;
  }
});

test("gate 5 to gate 6 when Maps only knows the station", async () => {
  const booking = await book();
  const { sessionId } = await start();
  places = [place("Metro Station", 0)];
  const quote = await tool(sessionId, "pickup_quote", { address: "Metro gate 6" });
  assert.match(quote.message, /driver will also see the customer's words: "Metro gate 6"/);
  await customerThinks("pickup");
  await tool(sessionId, "pickup_confirm");
  assert.equal((await giveCode(sessionId, "pickup")).ok, true);
  const saved = await Booking.findById(booking.id);
  assert.equal(saved.srcText, "Metro gate 6 (Metro Station, New Delhi)");
  assert.equal(saved.price, 680);
});

test("agreeing before the place was looked up sends the agent back to look", async () => {
  await book();
  const { sessionId } = await start();
  const early = await tool(sessionId, "pickup_confirm");
  assert.equal(early.code, "no_quote");
  assert.match(early.message, /Call pickup_quote now/);
  const result = runChecks({ transcript: [], toolCalls: [{ name: "pickup_confirm", ok: false, code: "no_quote" }] });
  assert.equal(result.find((c) => c.name === "checked_before_asking").pass, false);
});

test("the fare can still be asked after cancelling on the call", async () => {
  await book();
  const { sessionId } = await start();
  await tool(sessionId, "cancel_quote");
  assert.equal((await giveCode(sessionId, "cancel")).ok, true);
  const details = await tool(sessionId, "booking_details");
  assert.equal(details.ok, true);
  assert.match(details.message, /Fare: ₹/);
  assert.equal((await tool(sessionId, "driver_location")).ok, false);
});

test("spoken distance matches the figure in kilometres", () => {
  assert.equal(spokenDistance(2860), "तीन किलोमीटर");
  assert.equal(spokenDistance(2700), "पौने तीन किलोमीटर");
  assert.equal(spokenDistance(1500), "डेढ़ किलोमीटर");
});

test("a callback is saved once per call and an admin can close it", async () => {
  await book();
  const { sessionId } = await start();
  assert.equal((await tool(sessionId, "prepare_transfer", { target: "support" })).code, "support_closed");
  await tool(sessionId, "request_callback", { reason: "Refund for last trip" });
  await tool(sessionId, "request_callback", { reason: "Refund for last trip, please" });
  const { callbacks } = await send("/admin/support/callbacks", { token: adminToken });
  assert.equal(callbacks.length, 1);
  assert.equal((await send(`/admin/support/callbacks/${callbacks[0]._id}/resolve`, { token: adminToken, method: "POST" })).callback.status, "resolved");
  assert.equal((await send("/admin/support/calls", { token: userToken })).status, 403);
});

test("a tool can be switched off without a deploy", async () => {
  await book();
  const { sessionId } = await start();
  process.env.VOICE_DISABLED_TOOLS = "trip_status, cancel_quote";
  assert.equal((await tool(sessionId, "trip_status")).code, "switched_off");
  process.env.VOICE_DISABLED_TOOLS = "";
});

test("webhook: signature required, repeat-safe, ends the session, flags false claims", async () => {
  await book();
  const { sessionId } = await start(PHONE, "int-1");
  const body = JSON.stringify({
    interaction_id: "int-1", duration: 42, app_version: 1, final_agent_variables: { session_id: sessionId, call_outcome: "resolved" },
    interaction_transcript: [{ role: "agent", en_text: "Your booking has been cancelled." }],
  });
  const timestamp = String(Date.now());
  const signature = crypto.createHmac("sha256", "whsec_test").update(`${timestamp}.${body}`).digest("hex");
  const hook = (sig) => send("/voice/inbound/webhook", { body, headers: { "Sarvam-Signature": sig, "Sarvam-Timestamp": timestamp } });
  assert.equal((await hook("0".repeat(64))).status, 401);
  assert.equal((await hook(signature)).status, 200);
  assert.equal((await hook(signature)).status, 200);
  const calls = await InboundCall.find().lean();
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].status, calls[0].durationSeconds, calls[0].flagged], ["ended", 42, true]);
  assert.equal((await tool(sessionId, "trip_status")).status, 401);
});

test("call checks tell true statements from invented ones", () => {
  const failed = (text, toolCalls = []) => runChecks({ transcript: [{ role: "assistant", text }], toolCalls })
    .filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(failed("If you want, it will be cancelled. Shall I go ahead?"), []);
  assert.deepEqual(failed("Your refund has been approved."), ["no_refund_promise"]);
  assert.deepEqual(failed("The fee is ₹75."), ["amounts_come_from_tools"]);
  assert.deepEqual(failed("The fee is 50 rupees.", [{ name: "cancel_quote", ok: true, message: "the fee is ₹50" }]), []);
  const cancelled = { name: "verify_code", ok: true, message: "The booking is cancelled. Fee: ₹0." };
  assert.deepEqual(failed("Your booking has been cancelled.", [{ name: "cancel_quote", ok: true }, cancelled]), []);
  assert.deepEqual(failed("Your booking has been cancelled.", [{ name: "cancel_quote", ok: true }]), ["cancel_claim_is_true"]);
  assert.deepEqual(failed("Done.", [cancelled]), ["cancel_quoted_first"]);
  assert.deepEqual(failed("Call him on 98765 43210."), ["no_phone_number_spoken"]);
});

test("fares: India time, server price, login needed", async () => {
  assert.equal(indiaHour(new Date("2026-01-01T15:00:00Z")), 20);
  assert.equal(isNight(new Date("2026-01-01T15:00:00Z")), false, "8:30 PM is not a night trip");
  assert.equal(isNight(new Date("2026-01-01T18:00:00Z")), true);
  assert.equal(isNight(new Date("2026-01-01T05:00:00Z")), false);
  const fare = (vehicleType, distanceKm, extra) => priceFor({ distanceKm, vehicleType, ...extra }).price;
  assert.deepEqual(["motorcycle", "car", "truck", "bus"].map((type) => fare(type, 10)), [138, 196, 412, 625]);
  assert.equal(fare("motorcycle", 0.4), 48, "a short trip pays the minimum");
  assert.equal(fare("car", 10, { night: true }), 245);
  const trip = { src: { lat: PICKUP[0], lng: PICKUP[1] }, dest: { lat: DROP[0], lng: DROP[1] }, vehicleType: "truck" };
  assert.equal((await send("/get-price", { body: trip })).status, 401);
  const { data } = await send("/get-price", { token: userToken, body: trip });
  assert.equal(data.distanceKm, 10);
  assert.throws(() => jwt.verify(data.quoteToken, process.env.JWT_SECRET), "a quote is not a login token");
  const created = await send("/booking/create", { token: userToken, body: {
    src: { coordinates: PICKUP }, destn: { coordinates: DROP }, vehicleType: "truck", waitForDriver: true, price: 1, quoteToken: data.quoteToken,
  } });
  assert.equal(created.booking.price, data.price);
  const wait = Date.parse(created.booking.offerExpiresAt) - Date.now();
  assert.ok(wait > 290000 && wait <= 300000, "drivers get 5 minutes");
});

test("place search needs a login and says when it is unavailable", async () => {
  const search = (query, token = userToken) => send("/places/search?" + new URLSearchParams(query), { token, method: "GET" });
  assert.equal((await search({ q: "hospital" }, "bad")).status, 403);
  assert.deepEqual((await search({ q: "ho" })).places, [], "too short to be worth a paid search");
  places = [place("Sai Hospital", 1)];
  const found = await search({ q: "hospital", lat: PICKUP[0], lng: PICKUP[1] });
  assert.equal(found.places[0].name, "Sai Hospital");
  assert.ok(Number.isFinite(found.places[0].lat));
});

test("the driver's road comes from nearby places, without emojis or map codes", async () => {
  const booking = await book();
  const { sessionId } = await start();
  await redis.set(`driver:${driver.id}:location`, JSON.stringify({ ...north(1), updatedAt: Date.now() }), "EX", 60);
  const nearby = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url).includes("searchNearby")
    ? Response.json({ places: [
      { displayName: { text: "Pratap Medical 🥼💊" }, addressComponents: [{ longText: "New Colony", types: ["sublocality_level_1"] }, {}] },
      { displayName: { text: "Indian Bank" }, addressComponents: [{ longText: "Civil Line Road", types: ["route"] }] },
    ] })
    : nearby(url, options);
  try {
    const { message } = await tool(sessionId, "driver_location");
    assert.match(message, /near Civil Line Road, New Colony\. Nearest landmark: Pratap Medical\./);
  } finally {
    globalThis.fetch = nearby;
    await redis.del(`driver:${driver.id}:location`);
  }
  places = [{ displayName: { text: "Atal Chauk" }, formattedAddress: "M3M7+5MH, SH 5, Tagore Nagar", location: north(1) }];
  assert.match((await tool(sessionId, "pickup_quote", { address: "Atal Chauk" })).message, /New pickup: Atal Chauk, SH 5, Tagore Nagar, 1\.0 km/);
  await booking.deleteOne();
});

test("a promise to pass on feedback needs a recorded callback", () => {
  const check = (text, toolCalls = []) =>
    runChecks({ transcript: [{ role: "assistant", text }], toolCalls }).find((c) => c.name === "feedback_is_recorded").pass;
  const promise = "I will definitely pass this feedback to my team.";
  assert.equal(check(promise), false);
  assert.equal(check(promise, [{ name: "request_callback", ok: true }]), true);
  assert.equal(check("Shall I pass this to the team?"), true);
});

test("over the daily limit, the caller is told before agreeing, and never that it worked", async () => {
  const booking = await book();
  const { sessionId } = await start();
  assert.equal((await tool(sessionId, "cancel_quote")).ok, true);
  const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  await redis.set(`voice:actions:${user.id}:${day}`, 5, "EX", 60);
  const refused = await giveCode(sessionId, "cancel");
  assert.equal(refused.code, "daily_limit");
  assert.match(refused.message, /^FAILED: the booking is NOT cancelled/);
  assert.equal((await Booking.findById(booking.id)).status, "accepted");
  assert.equal((await tool(sessionId, "cancel_quote")).code, "daily_limit");
  assert.equal((await tool(sessionId, "pickup_quote", { address: "Mahila Thana" })).code, "daily_limit");

  const { toolCalls } = await InboundCall.findOne().lean();
  const checks = runChecks({ transcript: [{ role: "assistant", text: "Your booking has been cancelled." }], toolCalls });
  assert.equal(checks.find((c) => c.name === "cancel_claim_is_true").pass, false, "a false claim is flagged");

  await Booking.updateOne({ _id: booking.id }, { demo: true });
  assert.equal((await tool(sessionId, "cancel_quote")).ok, true, "demo trips have no limit");
  assert.equal((await giveCode(sessionId, "cancel")).ok, true);
});

test("payments count only when Stripe confirms them", async () => {
  const booking = await book("completed");
  const pay = (paymentId) => send(`/booking/${booking.id}/payment`, { token: userToken, method: "PUT", body: { paymentId } });
  const intent = (extra) => ({ id: "pi", status: "succeeded", currency: "inr", amount: 68000, amount_received: 68000, metadata: { bookingId: booking.id }, ...extra });
  assert.equal((await pay("pi_fake")).status, 400);
  intents.pi_cheap = intent({ id: "pi_cheap", amount_received: 100 });
  assert.equal((await pay("pi_cheap")).status, 400);
  intents.pi_other = intent({ id: "pi_other", metadata: { bookingId: "someone-else" } });
  assert.equal((await pay("pi_other")).status, 400);
  assert.equal((await Booking.findById(booking.id)).paidAt, undefined);
  const prepare = () => send("/create-payment-intent", { token: userToken, body: { bookingId: booking.id } });
  assert.equal((await prepare()).clientSecret, "secret");
  Object.assign(intents.pi_new, { status: "succeeded", amount_received: 68000 });
  assert.equal((await prepare()).alreadyPaid, true, "a retry never charges twice");
  assert.equal((await Booking.findById(booking.id)).paidAmount, 680);
  const live = await book();
  assert.equal((await send("/create-payment-intent", { token: userToken, body: { bookingId: live.id } })).code, "nothing_due");
});
