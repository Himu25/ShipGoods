// One-time codes for support calls. A code appears on the customer's booking
// screen with what it will do, and reading it out is their consent: the server
// acts as soon as the right code arrives.
import crypto from "node:crypto";
import getRedisClient from "../redisClient.js";
import { getIO } from "./socketService.js";

export const PURPOSES = ["cancel", "pickup"];
const TTL_SECONDS = 600;
const codeKey = (bookingId, purpose) => `support:otp:${bookingId}:${purpose}`;

// Only the customer's own room: drivers never see a code.
const show = (booking, purpose, shown) =>
  getIO()?.to(`user:${booking.userId}`).emit("supportCode", { bookingId: String(booking._id), purpose, ...shown });

/** The codes on the customer's screen now: [{ purpose, code, detail }]. */
export async function activeCodes(bookingId) {
  const saved = await getRedisClient().mget(PURPOSES.map((purpose) => codeKey(bookingId, purpose)));
  return PURPOSES.map((purpose, i) => saved[i] && { purpose, ...JSON.parse(saved[i]) }).filter(Boolean);
}

/** Shows a code for this purpose; asking again shows the same one. `detail`
 * tells the customer what it does, for example "Free cancellation". */
export async function showCode(booking, purpose, detail) {
  const active = await activeCodes(booking._id);
  const others = active.filter((c) => c.purpose !== purpose).map((c) => c.code);
  let code = active.find((c) => c.purpose === purpose)?.code;
  while (!code || others.includes(code)) code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  await getRedisClient().set(codeKey(booking._id, purpose), JSON.stringify({ code, detail }), "EX", TTL_SECONDS);
  show(booking, purpose, { code, detail });
}

/** Uses up a code: the purpose it was for, or null when it is wrong. */
export async function useCode(booking, digits) {
  const match = (await activeCodes(booking._id)).find(({ code }) => code === digits);
  if (!match) return null;
  await hideCodes(booking, [match.purpose]);
  return match.purpose;
}

export async function hideCodes(booking, purposes = PURPOSES) {
  await getRedisClient().del(purposes.map((purpose) => codeKey(booking._id, purpose)));
  for (const purpose of purposes) show(booking, purpose, { code: null });
}
