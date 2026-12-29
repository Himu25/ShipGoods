import { normalizePhone } from "./sarvam/outbound.js";

// Accept Indian national numbers or an international number with a + prefix.
// Check the original input before the dialer strips punctuation.
export function loginPhone(value) {
  if (typeof value !== "string" || !/^\+?[0-9][0-9 ()-]*$/.test(value.trim())) return null;
  const phone = normalizePhone(value);
  if (!phone || phone.startsWith("+0")) return null;
  if (phone.startsWith("+91") && phone.length !== 13) return null;
  return phone;
}

// An omitted or blank email must stay absent in MongoDB.
export function optionalEmail(value) {
  if (value == null) return undefined;
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email) return undefined;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
