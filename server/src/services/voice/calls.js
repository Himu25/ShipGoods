// The life of one inbound support call: identify the caller when it starts,
// give the agent a short-lived session, and close it when Sarvam's webhook
// arrives.
import crypto from "node:crypto";
import { CALLABLE_STATUSES, callsPerBooking } from "../../config/policies.js";
import Booking from "../../models/Booking.js";
import Driver from "../../models/Driver.js";
import InboundCall from "../../models/InboundCall.js";
import User from "../../models/User.js";
import { normalizePhone } from "../accountContact.js";
import { offerState } from "../bookings.js";
import { hideCodes } from "../supportCodes.js";
import { runChecks } from "./checks.js";

const SESSION_MAX_MS = 30 * 60 * 1000; // the agent's own limit is 5 minutes
const MAX_BOOKINGS = 5;

const newSessionId = () => crypto.randomBytes(24).toString("base64url");

/** The admin whose fleet carries this booking, or null. */
async function fleetAdmin(booking) {
  const driver = booking?.driverId && (await Driver.findById(booking.driverId).select("adminId demo").lean());
  return (!driver?.demo && driver?.adminId) || null;
}

/** Which bookings this caller may talk about, or why there are none. This is
 * the cost gate: calling only makes sense between a driver accepting and the
 * goods being collected, and only a few times per booking. */
async function admit(userId, interactionId) {
  const recent = await Booking.find({ userId, status: { $in: ["pending", "accepted", "arrived", "collected"] } })
    .sort({ createdAt: -1, _id: -1 }).limit(20).lean();
  const callable = recent.filter((b) => CALLABLE_STATUSES.includes(b.status)).slice(0, MAX_BOOKINGS);
  if (!callable.length) {
    if (recent.some((b) => offerState(b).status === "pending")) return { blocked: "finding_driver" };
    if (recent.some((b) => b.status === "collected")) return { blocked: "trip_started" };
    return { blocked: "no_active_booking" };
  }
  const used = await Promise.all(callable.map((b) => InboundCall.countDocuments({
    bookingId: b._id, ...(interactionId && { interactionId: { $ne: interactionId } }),
  })));
  const bookings = callable.filter((b, i) => used[i] < callsPerBooking());
  return bookings.length ? { bookings } : { blocked: "call_limit" };
}

export async function chooseBooking(call, bookingId) {
  const booking = await Booking.findById(bookingId).select("driverId").lean();
  const adminId = await fleetAdmin(booking);
  // A code given for one booking never counts for another.
  const verifiedFor = String(call.bookingId) === String(bookingId) ? call.verifiedFor : [];
  await InboundCall.updateOne({ _id: call._id }, { bookingId, adminId, verifiedFor });
  Object.assign(call, { bookingId, verifiedFor });
}

/** Phone networks may send a local number with a leading 0. */
const callerPhone = (raw) => normalizePhone(String(raw || "").trim().replace(/^0(?=\d{10}$)/, ""));

/** The agent's first words. A caller who can't be helped hears why at once,
 * so the call ends in seconds. */
const OPENING_LINES = {
  welcome: "नमस्ते, शिपगुड्स से शुभ बोल रहा हूँ। बताइए, क्या मदद करूँ?",
  unknown_number: "नमस्ते, यह शिपगुड्स सपोर्ट है। यह नंबर हमारे पास रजिस्टर्ड नहीं है। कृपया अपने रजिस्टर्ड नंबर से कॉल कीजिए। धन्यवाद।",
  finding_driver: "नमस्ते, यह शिपगुड्स सपोर्ट है। अभी आपके लिए ड्राइवर ढूँढा जा रहा है। ड्राइवर मिलते ही आप यहाँ कॉल कर सकते हैं। धन्यवाद।",
  trip_started: "नमस्ते, यह शिपगुड्स सपोर्ट है। आपका सामान ड्राइवर के पास है और रास्ते में है। आगे की जानकारी ऐप में देखिए। धन्यवाद।",
  no_active_booking: "नमस्ते, यह शिपगुड्स सपोर्ट है। अभी आपकी कोई चालू बुकिंग नहीं है। नई बुकिंग आप ऐप से कर सकते हैं। धन्यवाद।",
  call_limit: "नमस्ते, यह शिपगुड्स सपोर्ट है। इस बुकिंग के लिए कॉल की सीमा पूरी हो चुकी है। कृपया आगे की जानकारी ऐप में देखिए। धन्यवाद।",
};

/** Called by Sarvam before the agent speaks. */
export async function startCall({ phone: rawPhone, interactionId }) {
  const phone = callerPhone(rawPhone);
  const user = phone && (await User.findOne({ phone, phoneLogin: true, role: "user" }).select("name").lean());
  const { bookings = [], blocked } = user ? await admit(user._id, interactionId) : { blocked: "unknown_number" };

  const fields = { sessionId: newSessionId(), phone, userId: user?._id, bookingIds: bookings.map((b) => b._id), blocked };
  let call;
  try {
    call = await InboundCall.create({ ...fields, interactionId: interactionId || undefined });
  } catch (error) {
    if (error.code !== 11000 || !interactionId) throw error;
    // Sarvam retried the hook: same call, fresh session.
    call = await InboundCall.findOneAndUpdate({ interactionId, status: "active" }, fields, { new: true });
    if (!call) throw error;
  }
  // Don't guess between several live trips; the agent asks.
  if (bookings.length === 1) await chooseBooking(call, bookings[0]._id);

  return {
    sessionId: fields.sessionId,
    openingLine: OPENING_LINES[blocked || "welcome"],
    callerStatus: blocked || (bookings.length === 1 ? "one_booking" : "several_bookings"),
  };
}

/** The live call behind a session id, or null. */
export function findActiveCall(sessionId) {
  if (typeof sessionId !== "string" || sessionId.length < 20) return null;
  return InboundCall.findOne({
    sessionId, status: "active", createdAt: { $gt: new Date(Date.now() - SESSION_MAX_MS) },
  });
}

/** Sarvam signs HMAC-SHA256 over "<timestamp>.<raw body>". */
export function validSignature({ rawBody, timestamp, signature, secret }) {
  if (!secret || !rawBody || !timestamp || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  // The docs don't name the text encoding, so accept hex or base64, with or
  // without a "sha256=" / "v1=" style prefix.
  const value = String(signature).trim().replace(/^[a-z0-9]+[=,](?=.{40,})/i, "");
  return ["hex", "base64"].some((encoding) => {
    const given = Buffer.from(value, encoding);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

/** Saves the finished call and grades it. Safe to receive more than once. */
export async function finishCall(payload) {
  const { interaction_id: interactionId } = payload;
  if (typeof interactionId !== "string" || !interactionId) return null;
  const variables = payload.final_agent_variables || {};
  const reported = { ...variables, ...payload.output_agent_variables };
  const transcript = (payload.interaction_transcript || []).map((turn) => ({
    role: turn.role === "agent" ? "assistant" : "user",
    text: String(turn.en_text || ""),
    original: turn.indic_text || undefined,
  }));

  const session = typeof variables.session_id === "string" && variables.session_id;
  const call =
    (session && (await InboundCall.findOne({ sessionId: session }))) ||
    (await InboundCall.findOne({ interactionId })) ||
    // The start hook never reached us; keep the call so it isn't invisible.
    new InboundCall({ sessionId: newSessionId(), phone: callerPhone(payload.user_phone_number) });

  call.set({
    interactionId,
    status: "ended",
    endedAt: payload.end_datetime ? new Date(payload.end_datetime) : new Date(),
    durationSeconds: payload.duration,
    recordingUrl: payload.recording_url || undefined,
    agentVersion: payload.app_version,
    outcome: reported.call_outcome || undefined,
    summary: reported.call_summary || undefined,
    transcript,
  });
  call.checks = runChecks({ transcript, toolCalls: call.toolCalls });
  call.flagged = call.checks.some((check) => !check.pass);
  await call.save();
  if (call.bookingId && call.userId) await hideCodes({ _id: call.bookingId, userId: call.userId });
  if (call.flagged) {
    console.warn(`Support call ${call.id} flagged:`, call.checks.filter((c) => !c.pass).map((c) => c.name).join(", "));
  }
  return call;
}
