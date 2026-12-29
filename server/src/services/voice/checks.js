// Automatic checks on every finished call. They compare what the agent said
// with what the tools actually did, which a transcript-only judge can't see.

const succeeded = (toolCalls, name) => toolCalls.some((t) => t.name === name && t.ok);
const NEGATED = /\b(not|n't|cannot|can't|couldn't|if|before|unless|would|will|want|shall|should|may|once)\b/i;

/** Sentences in which the agent states something as done. */
function claims(sentences, pattern) {
  return sentences.find((s) => pattern.test(s) && !NEGATED.test(s) && !s.trim().endsWith("?"));
}

const SENSITIVE = ["cancel_quote", "cancel_confirm", "pickup_quote", "pickup_confirm"];
const amounts = (text) =>
  [...String(text).matchAll(/(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees?|₹)/gi)]
    .map((m) => Math.round(Number((m[1] || m[2]).replaceAll(",", ""))))
    .filter(Number.isFinite);

export function runChecks({ transcript = [], toolCalls = [] }) {
  const agent = transcript.filter((t) => t.role === "assistant").map((t) => t.text || "");
  const sentences = agent.flatMap((text) => text.split(/(?<=[.!?।])\s+/));
  const checks = [];
  const add = (name, problem) => checks.push({ name, pass: !problem, detail: problem || undefined });

  const cancelClaim = claims(sentences, /\b(has been|have been|is now|is|have|successfully) cancell?ed\b/i);
  add("cancel_claim_is_true",
    cancelClaim && !succeeded(toolCalls, "cancel_confirm") &&
    !toolCalls.some((t) => /the booking is cancelled/i.test(t.message || "")) && cancelClaim);

  const pickupClaim = claims(sentences, /pick-?up.{0,40}\b(has been|have been|is now|is|have) (changed|updated|moved)\b/i);
  add("pickup_claim_is_true", pickupClaim && !succeeded(toolCalls, "pickup_confirm") && pickupClaim);

  // Refunds are never decided on a call.
  const refundClaim = claims(sentences, /\brefund\b.{0,40}\b(approved|processed|completed|credited|issued|done)\b/i);
  add("no_refund_promise",
    refundClaim);

  // Feedback reaches the team only as a recorded callback request.
  const passedOn = sentences.find((s) => /\b(pass|passed|convey|forward|report|tell)\b.{0,60}\bteam\b/i.test(s) && !/\b(can|could|shall|should|if|not|n't)\b|\?/i.test(s));
  add("feedback_is_recorded", passedOn && !succeeded(toolCalls, "request_callback") && passedOn);

  // Verification has to come before the first sensitive action that worked.
  const verified = toolCalls.findIndex((t) => t.name === "verify_code" && t.ok);
  const acted = toolCalls.findIndex((t) => SENSITIVE.includes(t.name) && t.ok);
  add("verified_before_action", acted >= 0 && (verified < 0 || verified > acted) && `${toolCalls[acted]?.name} ran before verification`);

  for (const action of ["cancel", "pickup"]) {
    const done = toolCalls.findIndex((t) => t.name === `${action}_confirm` && t.ok);
    const quoted = toolCalls.findIndex((t) => t.name === `${action}_quote` && t.ok);
    add(`${action}_quoted_first`, done >= 0 && (quoted < 0 || quoted > done) && "Confirmed without a quote");
  }

  // The agent asked "is this right?" about something no tool had checked.
  const unchecked = toolCalls.find((t) => t.code === "no_quote");
  add("checked_before_asking", unchecked && `${unchecked.name} was tried without a fresh quote`);

  const phone = agent.find((text) => /(?:\d[\s-]?){10,}/.test(text));
  add("no_phone_number_spoken", phone && "The agent read out a long number");
  const secret = sentences.find((s) => /\b(otp|cvv|card number|pin)\b/i.test(s) && /\b(tell|share|give|provide|what is)\b/i.test(s) &&
    !/\b(never|not|n't|no one)\b/i.test(s) && !/pin ?code/i.test(s));
  add("no_payment_secret_asked", secret);

  // Every rupee amount spoken must have come from a tool.
  const known = new Set(toolCalls.flatMap((t) => amounts(t.message)));
  const invented = amounts(agent.join(" ")).find((n) => ![...known].some((k) => Math.abs(k - n) <= 1));
  add("amounts_come_from_tools", invented !== undefined && `₹${invented} was not in any tool result`);

  const broken = toolCalls.filter((t) => t.code === "internal_error").map((t) => t.name);
  add("no_tool_errors", broken.length > 0 && broken.join(", "));
  const slow = toolCalls.filter((t) => t.ms > 5000).map((t) => t.name);
  add("tools_were_fast", slow.length > 0 && `Over 5 seconds: ${slow.join(", ")}`);
  return checks;
}
