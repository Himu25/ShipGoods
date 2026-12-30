// One-time codes for support calls. A code is made only when the caller asks
// to cancel or to move the pickup, is shown on their booking screen, and works
// for that one purpose. It proves the caller has the app open.
import crypto from "node:crypto";
import getRedisClient from "../redisClient.js";
import { getIO } from "./socketService.js";

export const PURPOSES = ["cancel", "pickup"];
const TTL_SECONDS = 600;
const codeKey = (bookingId, purpose) => `support:code:${bookingId}:${purpose}`;

// Only the customer's own room: drivers never see a code.
const show = (booking, purpose, code) =>
  getIO()?.to(`user:${booking.userId}`).emit("supportCode", { bookingId: String(booking._id), purpose, code });

/** The codes on the customer's screen now: [{ purpose, code }]. */
export async function activeCodes(bookingId) {
  const codes = await getRedisClient().mget(PURPOSES.map((purpose) => codeKey(bookingId, purpose)));
  return PURPOSES.map((purpose, i) => ({ purpose, code: codes[i] })).filter(({ code }) => code);
}

/** Shows a code for this purpose; asking again shows the same one. */
export async function showCode(booking, purpose) {
  const others = (await activeCodes(booking._id)).filter((c) => c.purpose !== purpose).map((c) => c.code);
  let code;
  do code = String(crypto.randomInt(0, 10000)).padStart(4, "0"); while (others.includes(code));
  const redis = getRedisClient();
  await redis.set(codeKey(booking._id, purpose), code, "EX", TTL_SECONDS, "NX");
  code = await redis.get(codeKey(booking._id, purpose));
  show(booking, purpose, code);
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
  for (const purpose of purposes) show(booking, purpose, null);
}
