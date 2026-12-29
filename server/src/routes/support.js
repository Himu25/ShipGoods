// The admin's support desk: callback requests and call review.
import express from "express";
import mongoose from "mongoose";
import CallbackRequest from "../models/CallbackRequest.js";
import InboundCall from "../models/InboundCall.js";
import { authenticateToken, authorizeRole } from "../middleware/index.js";

const router = express.Router();
const adminOnly = [authenticateToken, authorizeRole("admin")];

/** An admin sees their own fleet's items, plus those tied to no fleet yet
 * (for example a caller we didn't recognise). */
const visibleTo = (adminId) => ({ $or: [{ adminId }, { adminId: null }] });

const wrap = (handler) => async (req, res) => {
  if (req.params.id && !mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid id." });
  try {
    await handler(req, res);
  } catch (error) {
    console.error("Support desk error:", error.message);
    res.status(500).json({ message: "Something went wrong. Please try again." });
  }
};

router.get("/admin/support/callbacks", adminOnly, wrap(async (req, res) => {
  const callbacks = await CallbackRequest.find(visibleTo(req.user.id))
    .sort({ status: 1, createdAt: -1 }).limit(100).populate("userId", "name").lean();
  res.json({ callbacks });
}));

router.post("/admin/support/callbacks/:id/resolve", adminOnly, wrap(async (req, res) => {
  const callback = await CallbackRequest.findOneAndUpdate(
    { _id: req.params.id, ...visibleTo(req.user.id) },
    { status: "resolved", resolvedBy: req.user.id, resolvedAt: new Date() },
    { new: true }
  );
  if (!callback) return res.status(404).json({ message: "Callback not found." });
  res.json({ callback });
}));

router.get("/admin/support/calls", adminOnly, wrap(async (req, res) => {
  const filter = { ...visibleTo(req.user.id), ...(req.query.flagged === "true" && { flagged: true }) };
  const calls = await InboundCall.find(filter).sort({ createdAt: -1 }).limit(100)
    .select("-toolCalls.args").populate("userId", "name").lean();
  res.json({ calls });
}));

export default router;
