import mongoose from "mongoose";

/** "Please have a person call me back", from a support call. */
const callbackRequestSchema = new mongoose.Schema(
  {
    phone: { type: String, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
    callId: { type: mongoose.Schema.Types.ObjectId, ref: "InboundCall", index: true },
    reason: { type: String, required: true, maxlength: 500 },
    status: { type: String, enum: ["open", "resolved"], default: "open" },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

export default mongoose.model("CallbackRequest", callbackRequestSchema);
