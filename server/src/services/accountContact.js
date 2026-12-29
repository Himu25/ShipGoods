/** Bare 10-digit Indian numbers become +91XXXXXXXXXX; anything else must
 * already be E.164. Returns null if it can't be a dialable number. */
export function normalizePhone(raw) {
  const digits = String(raw || "").replace(/[^\d+]/g, "");
  if (/^\+\d{10,15}$/.test(digits)) return digits;
  if (/^\d{10}$/.test(digits)) return `+91${digits}`;
  if (/^91\d{10}$/.test(digits)) return `+${digits}`;
  return null;
}

// Accept Indian national numbers or an international number with a + prefix.
// Check the original input before normalizing strips punctuation.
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
