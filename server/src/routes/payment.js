import express from "express";
import mongoose from "mongoose";
import Booking from "../models/Booking.js";
import { authenticateToken } from "../middleware/index.js";
import { PaymentError, preparePayment, recordPayment } from "../services/payments.js";

const router = express.Router();

async function ownBooking(id, userId) {
  if (!mongoose.isValidObjectId(id)) throw new PaymentError("invalid_booking", "bookingId is required", 400);
  const booking = await Booking.findOne({ _id: id, userId }).select("+paymentIntentId");
  if (!booking) throw new PaymentError("not_found", "Booking not found", 404);
  return booking;
}

function fail(res, error) {
  if (error instanceof PaymentError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  console.error("Payment error:", error.message);
  res.status(500).json({ message: "Payment failed" });
}

router.post("/create-payment-intent", authenticateToken, async (req, res) => {
  try {
    res.json(await preparePayment(await ownBooking(req.body.bookingId, req.user.id)));
  } catch (error) {
    fail(res, error);
  }
});

router.put("/booking/:bookingId/payment", authenticateToken, async (req, res) => {
  const { paymentId } = req.body;
  if (!paymentId || typeof paymentId !== "string") {
    return res.status(400).json({ message: "paymentId is required" });
  }
  try {
    await recordPayment(await ownBooking(req.params.bookingId, req.user.id), paymentId);
    res.json({ message: "Payment confirmed" });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
