// Endpoints Sarvam calls during an inbound support call.
import crypto from "node:crypto";
import express from "express";
import getRedisClient from "../redisClient.js";
import { getIO } from "../services/socketService.js";
import { findActiveCall, finishCall, startCall, validSignature } from "../services/voice/calls.js";
import { runTool, TOOLS } from "../services/voice/tools.js";

const router = express.Router();
export const WEBHOOK_PATH = "/api/voice/inbound/webhook";

function bearerMatches(req, secret) {
  const given = Buffer.from((req.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(secret || "");
  return expected.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** On-start hook: the only request that uses the long-lived secret. What it
 * returns works for this one call only. */
router.post("/voice/inbound/start", async (req, res) => {
  if (!bearerMatches(req, process.env.VOICE_START_SECRET)) return res.status(401).json({ error: "unauthorized" });
  try {
    res.json(await startCall({ phone: req.body?.phone, interactionId: req.body?.interactionId }));
  } catch (error) {
    console.error("Voice start error:", error.message);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/voice/inbound/tools/:tool", async (req, res) => {
  const { tool } = req.params;
  try {
    const { sessionId, ...args } = req.body || {};
    const call = await findActiveCall(sessionId);
    if (!call) return res.status(401).json({ error: "call_not_active" });
    if (!Object.hasOwn(TOOLS, tool)) return res.status(404).json({ error: "unknown_tool" });
    // A refusal is still a 200: the agent needs its message.
    res.json(await runTool({ name: tool, args, call, redis: getRedisClient(), io: getIO() }));
  } catch (error) {
    console.error("Voice tool error:", error.message);
    res.status(500).json({ error: "internal_error" });
  }
});

/** End-of-call webhook. A non-2xx answer makes the delivery retryable. */
router.post("/voice/inbound/webhook", async (req, res) => {
  const signed = validSignature({
    rawBody: req.rawBody,
    timestamp: req.get("Sarvam-Timestamp"),
    signature: req.get("Sarvam-Signature"),
    secret: process.env.SARVAM_WEBHOOK_SECRET,
  });
  if (!signed) return res.status(401).json({ error: "bad_signature" });
  try {
    await finishCall(req.body || {});
    res.json({ received: true });
  } catch (error) {
    console.error("Voice webhook error:", error.message);
    res.status(500).json({ error: "internal_error" });
  }
});

export default router;
