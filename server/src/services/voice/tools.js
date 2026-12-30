// What the inbound agent can do. Each tool returns { ok, message }: `message`
// is the only thing the agent hears, so it holds complete, true facts and
// never a phone number, an id or a code. Guardrails live here and not in the
// prompt, because a caller can talk a prompt round but not this file.
import mongoose from "mongoose";
import Booking from "../../models/Booking.js";
import CallbackRequest from "../../models/CallbackRequest.js";
import InboundCall from "../../models/InboundCall.js";
import User from "../../models/User.js";
import { FARES } from "../../config/price.js";
import { CALLABLE_STATUSES, capacityKg, pickupChangeMaxMeters } from "../../config/policies.js";
import {
  applyPickupChange, BookingError, cancelBooking, cancellationQuote, checkPickupMovable, offerState, quotePickupChange,
} from "../bookings.js";
import { FareError, indiaHour } from "../fare.js";
import { haversineMeters, pickupLatLng } from "../geo.js";
import { fetchNearbyLandmarks, fetchToll, searchPlaces } from "../googleMaps.js";
import { showCode, useCode } from "../supportCodes.js";
import { getDestinationETA, getDriverDetails, getDriverWhereabouts, getVehicleDetails } from "../tripService.js";
import { chooseBooking } from "./calls.js";
import { findPolicy } from "./policy.js";
import { spokenDistance, spokenPlate } from "./spokenHindi.js";

const MAX_TOOL_CALLS = 60; // per phone call
const QUOTE_TTL_SEC = 120;
// A person can't hear a fee and agree to it faster than this; a model that
// quotes and confirms in one breath can.
const MIN_THINK_MS = 3000;
const CODE_TRIES = 5; // per customer per hour
const ACTIONS_PER_DAY = 5;

const yes = (message, extra) => ({ ok: true, message, ...extra });
const no = (code, message, extra) => ({ ok: false, code, message, ...extra });

const minutes = (n) => `${n} minute${n === 1 ? "" : "s"}`;
const rupees = (n) => `₹${Math.round(n)}`;
const list = (parts) => parts.filter(Boolean).join(" ");
const cleanText = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const STATUS_WORDS = {
  pending: "we are still finding a driver",
  expired: "the request expired because no driver accepted in time",
  accepted: "the driver is on the way to the pickup",
  arrived: "the driver has arrived at the pickup",
  collected: "the goods are with the driver, on the way to the drop-off",
  completed: "the goods were delivered",
  cancelled: "the booking is cancelled",
};
function statusWords(booking) {
  const { status } = offerState(booking);
  if (status === "accepted" && booking.isScheduled && !booking.startedAt) {
    return `a driver is confirmed for the scheduled pickup on ${indiaTime(booking.scheduledTime)}`;
  }
  return STATUS_WORDS[status];
}
const indiaTime = (date) => new Date(date).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true,
});
const shortPlace = (text) => String(text || "unknown").split(",").slice(0, 2).join(",").trim();

/** Nobody knows a district road by a code like "MDR 160E". */
const roadName = (via) => via && !/^(MDR|ODR|VR)\s*-?\d/i.test(via);

/** Trip has a driver who is moving for this customer right now. */
const onTheMove = (booking) => {
  const { status } = offerState(booking);
  return Boolean(booking.driverId) && ["accepted", "arrived", "collected"].includes(status) &&
    !(booking.isScheduled && !booking.startedAt);
};
const noDriverYet = (booking) => no("no_active_driver", `There is no driver on the road for this booking: ${statusWords(booking)}.`);

// --- Booking selection -----------------------------------------------------

async function listBookings({ call }) {
  const rows = await Booking.find({ _id: { $in: call.bookingIds }, userId: call.userId }).lean();
  if (!rows.length) return no("no_bookings", "This customer has no active booking.");
  const byId = new Map(rows.map((b) => [String(b._id), b]));
  const lines = call.bookingIds.map((id, i) => {
    const b = byId.get(String(id));
    return b && `Booking ${i + 1}: ${b.vehicleType || "vehicle"} from ${shortPlace(b.srcText)} to ${shortPlace(b.destnText)}, ${statusWords(b)}.`;
  });
  return yes(list([...lines, "Describe them by place, then call select_booking with the number the customer means."]));
}

async function selectBooking({ call }, { number }) {
  const id = call.bookingIds[Number(number) - 1];
  if (!id) return no("bad_choice", `Choose a number from 1 to ${call.bookingIds.length}. Call list_bookings to hear them again.`);
  await chooseBooking(call, id);
  const booking = await Booking.findById(id).lean();
  return yes(`Selected: ${shortPlace(booking.srcText)} to ${shortPlace(booking.destnText)}, ${statusWords(booking)}.`);
}

// --- Live trip -------------------------------------------------------------

async function tripStatus({ booking, redis }) {
  if (!onTheMove(booking)) return yes(`Status: ${statusWords(booking)}.`);
  const driver = getDriverDetails(booking);
  const vehicle = getVehicleDetails(booking);
  const who = list([
    `Status: ${statusWords(booking)}.`,
    driver.driverFirstName && `Driver: ${driver.driverFirstName}.`,
    vehicle.available && `Vehicle: ${vehicle.model} (${vehicle.vehicleType}), number ${vehicle.numberPlate}; only if they ask for the number, say it as "${spokenPlate(vehicle.numberPlate)}".`,
  ]);
  if (booking.status === "arrived") return yes(who);
  const eta = await getDestinationETA(booking, redis);
  if (!eta.available) return yes(`${who} The live location isn't available right now, so don't give an arrival time.`);
  return yes(list([
    who,
    `Reaches the ${eta.headingTo} in about ${minutes(eta.etaMinutes)}. Say the minutes; only if they ask for the clock time, it is ${eta.arrivalTime}.`,
    `Distance left: ${(eta.remainingMeters / 1000).toFixed(1)} km; in Hindi say "${spokenDistance(eta.remainingMeters)}".`,
    eta.liveTraffic
      ? `Traffic is ${eta.trafficCondition}${eta.delayMinutes ? `, adding about ${minutes(eta.delayMinutes)}` : ""}${roadName(eta.via) ? `, via ${eta.via}` : ""}.`
      : "Live traffic isn't available, so this is an estimate from usual road speeds.",
  ]));
}

async function driverLocation({ booking, redis }) {
  if (!onTheMove(booking)) return noDriverYet(booking);
  const where = await getDriverWhereabouts(booking, redis);
  if (!where.available) return no("no_live_location", "The driver's live location isn't available right now. Don't guess; offer to connect the call to the driver.");
  const movement = { approaching: "The driver is getting closer.", stationary: "The driver hasn't moved since the last check.", moving_away: "The driver is moving away from the point for now." }[where.movement];
  const place = [where.road || where.nearRoad, where.area].filter(Boolean).join(", ");
  return yes(list([
    place && `The driver is ${where.road ? "on" : "near"} ${place}.`,
    !where.road && !where.nearRoad && "The road name isn't known; if asked, give the area or landmark instead.",
    where.nearLandmark && `Nearest landmark: ${where.nearLandmark}.`,
    `About ${(where.distanceMeters / 1000).toFixed(1)} km from the ${where.headingTo} in a straight line; in Hindi say "${spokenDistance(where.distanceMeters)}".`,
    movement,
    where.updatedSecondsAgo > 45 && `This position is ${where.updatedSecondsAgo} seconds old.`,
  ]));
}

async function bookingDetails({ booking }) {
  const vehicle = getVehicleDetails(booking);
  const type = booking.vehicleType || vehicle.vehicleType;
  const capacity = capacityKg(type, booking.vehicleId);
  const { status } = offerState(booking);
  const cancelling = cancellationQuote(booking);
  return yes(list([
    `Status: ${statusWords(booking)}.`,
    `Pickup: ${booking.srcText || "not named"}. Drop-off: ${booking.destnText || "not named"}.`,
    booking.isScheduled && booking.scheduledTime && `Scheduled for ${indiaTime(booking.scheduledTime)}.`,
    `Vehicle type: ${type || "not known"}${vehicle.model ? `, ${vehicle.model}` : ""}.`,
    capacity
      ? `It can carry ${booking.vehicleId?.capacityKg ? "up to" : "roughly up to"} ${capacity} kg.`
      : "The weight limit for this vehicle isn't recorded; suggest asking the driver.",
    `Fare: ${rupees(booking.price)}${booking.distance ? ` for ${booking.distance} km` : ""}.`,
    FARES[type] && `It is ${rupees(FARES[type].base)} for the first ${FARES[type].includedKm} km, then ${rupees(FARES[type].perKm)} per km, with any night, rain or long-distance charge included.`,
    cancelling.allowed && (cancelling.fee ? `Cancelling now would cost ${rupees(cancelling.fee)}, because the driver has arrived and waited.` : "Cancelling now would be free."),
    status === "accepted" && (booking.originalPickup?.length ? "The pickup was already changed once, so it can't be changed again." : "The pickup can still be changed once."),
    status === "cancelled" && `Cancellation fee: ${rupees(booking.cancellationFee || 0)}.`,
    booking.paidAt ? `Paid: ${rupees(booking.paidAmount)}.` : status === "completed" && "Payment is still due in the app.",
  ]));
}

/** Google prices tolls for cars only, so other vehicles hear that plainly. */
async function tollEstimate({ booking, redis }) {
  const from = pickupLatLng(booking.src);
  const to = booking.destn.coordinates.map(Number);
  const type = booking.vehicleType || booking.vehicleId?.type;
  const key = `toll:${from.lat},${from.lng}:${to.join(",")}`;
  const cached = await redis.get(key);
  const toll = cached ? JSON.parse(cached) : await fetchToll([from.lat, from.lng], to);
  if (!toll) return no("toll_unavailable", "The toll can't be checked right now. Say so and don't guess.");
  if (!cached) await redis.set(key, JSON.stringify(toll), "EX", 86400);
  if (!toll.tolls) return yes("Google Maps shows no toll on the route from the pickup to the drop-off.");
  if (type === "motorcycle") return yes("There is a toll road on the route, but two-wheelers are usually not charged at highway toll plazas. The fare doesn't include any toll.");
  return yes(list([
    toll.rupees === null ? "There is a toll on the route, but the amount isn't known." : `The toll from the pickup to the drop-off is about ${rupees(toll.rupees)} for a car with FASTag.`,
    ["truck", "bus"].includes(type) && `A ${type} usually pays more than a car, and that exact amount isn't known.`,
    "It is an estimate from Google Maps. The fare in the app doesn't include it.",
  ]));
}

async function messageDriver({ booking, io }, { message }) {
  if (!onTheMove(booking)) return noDriverYet(booking);
  const text = cleanText(message, 300);
  if (!text) return no("empty_message", "Ask what the driver should be told.");
  const delivered = await tellDriver(io, booking, `Customer: "${text}"`);
  return delivered
    ? yes("The driver's app has received the message.")
    : no("driver_offline", "The driver's app isn't connected, so the message was not delivered. Offer to connect the call to the driver.");
}

/** Shows a toast in the driver's app; true only if an app is connected. */
async function tellDriver(io, booking, text) {
  if (!io) return false;
  const room = `driver:${booking.driverId._id}`;
  const sockets = await io.in(room).fetchSockets().catch(() => []);
  if (!sockets.length) return false;
  io.to(room).emit("customerMessage", { bookingId: String(booking._id), text });
  return true;
}

// --- Policy ------------------------------------------------------

async function policyAnswer(ctx, { question }) {
  const answer = findPolicy(question);
  return answer ? yes(`Policy: ${answer}`) : no("no_policy", "There is no written policy on this. Say so, and offer a callback.");
}

// --- Verification ----------------------------------------------------------

const digitsOf = (value) => String(value ?? "")
  .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
  .replace(/\D/g, "");

// A request made before the code was given is kept, so the agent goes back and
// checks it instead of making up a place or a fare.
const waitingKey = (call) => `voice:waiting:${call._id}`;
async function nextStep(redis, call) {
  const raw = await redis.getdel(waitingKey(call));
  const waiting = raw && JSON.parse(raw);
  const todo = !waiting ? "Now call the quote tool for what the customer asked."
    : waiting.name === "cancel_quote" ? "Now call cancel_quote."
    : `Now call pickup_quote with address "${waiting.address}".`;
  return `${todo} Nothing has been checked yet, so say no place, distance, fare or fee until that tool answers.`;
}

const PURPOSE = {
  cancel: { code: "cancellation code", hindi: "कैंसिलेशन कोड", quote: "cancel_quote" },
  pickup: { code: "location code", hindi: "लोकेशन कोड", quote: "pickup_quote" },
};

/** Puts the right code on the customer's screen the first time it is needed.
 * Null once the caller has given it. */
async function askForCode({ booking, call, redis }, purpose, address = "") {
  if (call.verifiedFor.includes(purpose)) return null;
  const { code, hindi, quote } = PURPOSE[purpose];
  await redis.set(waitingKey(call), JSON.stringify({ name: quote, address }), "EX", 600);
  await showCode(booking, purpose);
  return no("not_verified", `A 4-digit ${code} ("${hindi}") has just appeared on the booking screen in the customer's app. Ask them to open the booking and read it out, then call verify_code. It is not the code used for anything else.`);
}

async function verifyCode({ booking, call, redis }, { code }) {
  const digits = digitsOf(code);
  if (digits.length !== 4) return no("bad_format", "The code has 4 digits, but a different number was heard. Ask the customer to say it once more, slowly.");
  const key = `voice:codeTries:${call.userId}`;
  const tries = await redis.incr(key);
  if (tries === 1) await redis.expire(key, 3600);
  if (tries > CODE_TRIES) return no("locked", "Too many wrong codes. This can't be done by phone for an hour. Offer a callback.");
  const purpose = await useCode(booking, digits);
  if (!purpose) return no("wrong_code", `That code doesn't match. ${CODE_TRIES - tries} tries left. Never hint at the right code.`);
  await redis.del(key);
  await InboundCall.updateOne({ _id: call._id }, { $addToSet: { verifiedFor: purpose } });
  return yes(`The ${PURPOSE[purpose].code} is right. ${await nextStep(redis, call)}`);
}

// --- Quote, then confirm ---------------------------------------------------
// The quote lives on the server under this call. Confirming takes no
// arguments, so the model can't alter a fee, an address or a booking.

const quoteKey = (call, action) => `voice:quote:${call._id}:${action}`;
const saveQuote = (redis, call, action, quote) =>
  redis.set(quoteKey(call, action), JSON.stringify({ ...quote, bookingId: String(call.bookingId), at: Date.now() }), "EX", QUOTE_TTL_SEC);

async function takeQuote(redis, call, action) {
  const raw = await redis.get(quoteKey(call, action));
  if (!raw) return { error: no("no_quote", `Not done: this was never checked, or the check expired. Call ${action}_quote now with what the customer already said, read out the result and ask again. Don't ask them to repeat it, and don't call it a technical problem.`) };
  if (Date.now() - JSON.parse(raw).at < MIN_THINK_MS) {
    return { error: no("ask_first", "Read the details to the customer, stop, and wait for a clear yes before confirming.") };
  }
  // Atomic, so two confirms can't both use it.
  const taken = await redis.getdel(quoteKey(call, action));
  if (!taken) return { error: no("already_used", "This is already being processed.") };
  const quote = JSON.parse(taken);
  if (quote.bookingId !== String(call.bookingId)) {
    return { error: no("other_booking", `The booking changed since the quote. Call ${action}_quote again.`) };
  }
  return { quote };
}

const actionsKey = (userId) =>
  `voice:actions:${userId}:${new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)}`;
/** Checked before a quote, so nobody agrees to a change that is then refused. */
const limitReached = async (redis, booking) =>
  !booking.demo && Number(await redis.get(actionsKey(booking.userId))) >= ACTIONS_PER_DAY;
async function withinDailyLimit(redis, booking) {
  if (booking.demo) return true; // demo trips cost nothing and are repeated often
  const key = actionsKey(booking.userId);
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, 2 * 86400);
  return used <= ACTIONS_PER_DAY;
}
const overLimit = () => no("daily_limit", "The daily limit for changes by phone is reached. The customer can still do this in the app. Say so, or offer a callback.");

async function cancelQuote({ booking, call, redis }) {
  if (await limitReached(redis, booking)) return overLimit();
  const quote = cancellationQuote(booking);
  if (!quote.allowed) return no("not_cancellable", quote.message);
  const codeNeeded = await askForCode({ booking, call, redis }, "cancel");
  if (codeNeeded) return codeNeeded;
  await saveQuote(redis, call, "cancel", { fee: quote.fee });
  return yes(list([
    `Cancelling ${shortPlace(booking.srcText)} to ${shortPlace(booking.destnText)}:`,
    quote.fee ? `the fee is ${rupees(quote.fee)}.` : "it is free.",
    quote.fee > 0 && "The fee applies because the driver arrived and has already waited.",
    "Nothing is cancelled yet. Tell the customer the fee, ask for a clear yes, then call cancel_confirm.",
  ]));
}

/** Runs a confirmed action once per call and booking. When the customer talks over the
 * agent, the platform drops the answer and asks again; the repeat must hear
 * the same result and not "failed". */
async function once(redis, call, action, run) {
  const doneKey = `voice:done:${call._id}:${call.bookingId}:${action}`;
  const busyKey = `voice:busy:${call._id}:${call.bookingId}:${action}`;
  for (let i = 0; i < 25; i++) {
    const done = await redis.get(doneKey);
    if (done) return yes(done);
    if (await redis.set(busyKey, "1", "EX", 20, "NX")) {
      try {
        const finished = await redis.get(doneKey);
        if (finished) return yes(finished);
        const result = await run();
        if (result.ok) await redis.set(doneKey, result.message, "EX", 1800);
        return result;
      } finally {
        await redis.del(busyKey);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return no("in_progress", "It isn't known yet whether this went through. Check with booking_details before saying anything.");
}

async function cancelConfirm({ booking: current, call, redis }) {
  if (current.status === "cancelled") return yes(`The booking is cancelled. Fee: ${rupees(current.cancellationFee || 0)}.`);
  const { quote, error } = await takeQuote(redis, call, "cancel");
  if (error) return error;
  if (!(await withinDailyLimit(redis, current))) return overLimit();
  try {
    const booking = await cancelBooking({ bookingId: call.bookingId, userId: call.userId, acceptedFee: quote.fee, source: "voice" });
    return yes(`The booking is cancelled. Fee: ${rupees(booking.cancellationFee)}.${booking.cancellationFee ? " It can be paid in the app." : ""}`);
  } catch (err) {
    if (err.code === "fee_changed") {
      return no("fee_changed", `Not cancelled: the fee is now ${rupees(err.extra.fee)}. Call cancel_quote again and ask the customer.`);
    }
    throw err;
  }
}

const placeLabel = ({ name, address }) =>
  address.startsWith(name) ? address : [name, address].filter(Boolean).join(", ");

// Easiest to recognise from the street, first.
const LANDMARK_ORDER = ["hindu_temple", "mosque", "church", "school", "gas_station", "park", "atm"];
const wordsOf = (text) => String(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) || [];

/** Something well known beside a place, so the caller can tell two similarly
 * named places apart; null when there is nothing useful. */
async function landmarkNear(place) {
  const own = new Set(wordsOf(place.name));
  const rank = ({ types }) => {
    const i = LANDMARK_ORDER.findIndex((type) => types.includes(type));
    return i < 0 ? LANDMARK_ORDER.length : i;
  };
  const near = (await fetchNearbyLandmarks(place.lat, place.lng, 8)).filter(({ name }) => !wordsOf(name).some((word) => own.has(word)));
  return near.sort((a, b) => rank(a) - rank(b))[0]?.name || null;
}

async function pickupQuote({ booking, call, redis }, { address }) {
  if (booking.status !== "accepted") {
    return no("too_late", "The driver is already at the pickup, so it can't be changed. Offer to connect the call to the driver.");
  }
  checkPickupMovable(booking); // refuse before showing a code
  if (await limitReached(redis, booking)) return overLimit();
  const text = cleanText(address, 200);
  if (text.length < 2) return no("need_address", "Ask where the new pickup should be.");
  const codeNeeded = await askForCode({ booking, call, redis }, "pickup", text);
  if (codeNeeded) return codeNeeded;
  const now = pickupLatLng(booking.src);
  const places = await searchPlaces(text, { ...now, radius: pickupChangeMaxMeters() });
  if (!places) return no("maps_unavailable", "Address search isn't available right now. Offer to connect the call to the driver.");
  if (!places.length) return no("place_not_found", "Couldn't find that place. Ask for a nearby landmark and the area.");
  // Same-named places exist all over the city; prefer one that is in range.
  const inRange = (p) => haversineMeters(now.lat, now.lng, p.lat, p.lng) <= pickupChangeMaxMeters();
  const place = places.find(inRange) || places[0];
  // Keep the caller's own words when Maps lost a detail such as "gate 6".
  const found = placeLabel(place);
  const missing = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.some((word) => /\d/.test(word) && !found.toLowerCase().includes(word));
  const label = missing ? `${text} (${found})` : found;
  const others = places.filter((p) => p !== place && inRange(p)).slice(0, 2).map(placeLabel);
  const [change, landmark] = await Promise.all([
    quotePickupChange(booking, [place.lat, place.lng]), landmarkNear(place),
  ]);
  await saveQuote(redis, call, "pickup", { change: { ...change, text: label } });
  return yes(list([
    `New pickup: ${found}, ${(change.fromOriginalMeters / 1000).toFixed(1)} km from the original.`,
    `The fare changes from ${rupees(booking.price)} to ${rupees(change.price)}.`,
    missing && `Google Maps doesn't show the exact spot, so the driver will also see the customer's words: "${text}". Tell the customer this.`,
    others.length > 0 && `Other matches on Google Maps: ${others.join("; ")}.`,
    `Nothing is changed yet. Ask whether they mean ${place.name || found}${landmark ? `, the one near ${landmark}` : ""}, and tell them the new fare. Also say that the pickup can be changed only once. After a clear yes, call pickup_confirm. If they mean another place, ask for its name and call pickup_quote again.`,
  ]));
}

async function pickupConfirm({ booking: current, call, redis }) {
  const { quote, error } = await takeQuote(redis, call, "pickup");
  if (error) return error;
  if (!(await withinDailyLimit(redis, current))) return overLimit();
  const booking = await applyPickupChange({ bookingId: call.bookingId, userId: call.userId, change: quote.change });
  return yes(`The pickup is changed to ${shortPlace(booking.srcText)}, and the driver's map is updated. New fare: ${rupees(booking.price)}.`);
}

// --- Reaching a person -----------------------------------------------------

/** SUPPORT_HOURS="9-21" in India time; open all day when unset. */
function supportOpen() {
  const [from, to] = String(process.env.SUPPORT_HOURS || "0-24").split("-").map(Number);
  const hour = indiaHour();
  return hour >= from && hour < to;
}

const E164 = /^\+\d{10,15}$/;

/** Gives the platform the number to dial. It goes into a call variable and
 * never into `message`, so the agent can't read it out. */
async function prepareTransfer({ call, booking, io }, { target }) {
  const connect = (number, who) =>
    yes(`Ready. Tell the customer you are connecting them to ${who}, then use call_transfer now.`, { transferTo: number });

  if (target === "support") {
    const number = process.env.SUPPORT_PHONE_NUMBER || "";
    if (E164.test(number) && supportOpen()) return connect(number, "our support team");
    return no("support_closed", "No one is available to take the call right now. Offer a callback with request_callback.");
  }
  if (target !== "driver") return no("bad_target", "target must be driver or support.");
  if (!booking) return no("choose_booking", "Ask which booking this is about, using list_bookings.");
  if (!onTheMove(booking)) return noDriverYet(booking);
  if (booking.demo) return no("demo_driver", "This is a demo trip with a pretend driver, who has no phone. Say so honestly. Everything else on this call works.");
  const driver = await User.findOne({ driverId: booking.driverId._id, role: "driver" }).select("phone").lean();
  if (E164.test(driver?.phone || "")) return connect(driver.phone, "the driver");
  const asked = await tellDriver(io, booking, "Customer asked you to call them.");
  return no("no_driver_number", asked
    ? "The driver can't be connected directly, but the driver's app has been asked to call the customer."
    : "The driver can't be reached right now. Offer a callback.");
}

async function requestCallback({ call }, { reason }) {
  if (!call.phone) return no("no_number", "The caller's number is hidden, so we can't call back. Ask them to use the app.");
  const text = cleanText(reason, 500) || "Customer asked for a callback";
  // One open request per phone call, however often the tool runs.
  await CallbackRequest.findOneAndUpdate(
    { callId: call._id },
    { $set: { reason: text, bookingId: call.bookingId, adminId: call.adminId },
      $setOnInsert: { phone: call.phone, userId: call.userId } },
    { upsert: true }
  );
  return yes("The callback request is recorded for the number they are calling from. Don't promise an exact time.");
}

// `booking`: needs a chosen booking. `verified`: needs the code for that purpose.
// `live`: refused once the chosen booking is past collection.
// `afterCancel`: still answers when the booking was cancelled, e.g. on this call.
export const TOOLS = {
  list_bookings: { run: listBookings },
  select_booking: { run: selectBooking },
  trip_status: { run: tripStatus, booking: true },
  driver_location: { run: driverLocation, booking: true },
  booking_details: { run: bookingDetails, booking: true, afterCancel: true },
  toll_estimate: { run: tollEstimate, booking: true },
  message_driver: { run: messageDriver, booking: true },
  policy_answer: { run: policyAnswer },
  verify_code: { run: verifyCode, booking: true },
  cancel_quote: { run: cancelQuote, booking: true },
  cancel_confirm: { run: (ctx) => once(ctx.redis, ctx.call, "cancel", () => cancelConfirm(ctx)), booking: true, verified: "cancel", afterCancel: true },
  pickup_quote: { run: pickupQuote, booking: true },
  pickup_confirm: { run: (ctx) => once(ctx.redis, ctx.call, "pickup", () => pickupConfirm(ctx)), booking: true, verified: "pickup" },
  prepare_transfer: { run: prepareTransfer, live: true },
  request_callback: { run: requestCallback },
};

const switchedOff = (name) => String(process.env.VOICE_DISABLED_TOOLS || "").split(",").some((t) => t.trim() === name);

async function guard(tool, name, call) {
  if (switchedOff(name)) return no("switched_off", "This isn't available by phone right now. Offer a callback.");
  if (call.toolCalls.length >= MAX_TOOL_CALLS) return no("call_limit", "Too many requests on this call. Offer a callback and close the call.");
  if (call.blocked || !call.userId) return no("not_allowed", "This caller can't use the support line right now. Say goodbye and end the call.");
  if (!tool.booking) return null;
  if (!call.bookingId) {
    return call.bookingIds.length
      ? no("choose_booking", "Ask which booking this is about, using list_bookings.")
      : no("no_bookings", "This customer has no active booking.");
  }
  if (tool.verified && !call.verifiedFor.includes(tool.verified)) {
    return no("not_verified", `Call ${tool.verified}_quote first. It shows the customer the code they need.`);
  }
  return null;
}

const NOT_DONE = {
  cancel_confirm: "FAILED: the booking is NOT cancelled. Tell the customer that.",
  pickup_confirm: "FAILED: the pickup is NOT changed. Tell the customer that.",
};

const loggable = (args) => Object.fromEntries(
  Object.entries(args).slice(0, 10).map(([key, value]) => [key.replace(/[.$]/g, "_"), cleanText(value, 500)])
);

/** Runs one tool for a call and records it. Never throws. */
export async function runTool({ name, args = {}, call, redis, io }) {
  const tool = TOOLS[name];
  const started = Date.now();
  let result;
  try {
    result = await guard(tool, name, call);
    if (!result) {
      // Always reloaded, and always by owner.
      const booking = mongoose.isValidObjectId(call.bookingId) && call.userId
        ? await Booking.findOne({ _id: call.bookingId, userId: call.userId }).populate("driverId").populate("vehicleId").lean()
        : null;
      result = tool.booking && !booking ? no("no_bookings", "That booking could not be found.")
        // The driver may collect the goods while the customer is talking.
        : (tool.booking || tool.live) && booking && !CALLABLE_STATUSES.includes(booking.status) &&
            !(tool.afterCancel && booking.status === "cancelled")
          ? no("line_closed", `This can't be done by phone any more: ${statusWords(booking)}. The app shows everything from here. Say goodbye and end the call.`)
        : await tool.run({ call, booking, redis, io }, args);
    }
  } catch (error) {
    if (error instanceof BookingError || error instanceof FareError) {
      result = no(error.code, error.message);
    } else {
      console.error(`Voice tool ${name} failed:`, error);
      result = no("internal_error", "This isn't working right now. Say so honestly, and offer a callback.");
    }
  }
  // Said first, because the agent once announced a refused cancellation as done.
  if (!result.ok && NOT_DONE[name] && result.code !== "in_progress") result = { ...result, message: `${NOT_DONE[name]} ${result.message}` };
  await InboundCall.updateOne(
    { _id: call._id },
    { $push: { toolCalls: {
      name, ok: result.ok, code: result.code, message: result.message, ms: Date.now() - started,
      args: name === "verify_code" ? { code: "[hidden]" } : loggable(args),
    } } }
  ).catch((error) => console.error("Voice tool log failed:", error.message));
  return result;
}
