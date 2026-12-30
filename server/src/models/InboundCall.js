import mongoose from "mongoose";

const RETENTION_DAYS = Number(process.env.VOICE_RETENTION_DAYS) || 90;

const turnSchema = new mongoose.Schema(
  { role: { type: String, enum: ["user", "assistant"] }, text: String, original: String },
  { _id: false }
);

const toolCallSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    args: { type: mongoose.Schema.Types.Mixed },
    ok: { type: Boolean, required: true },
    code: { type: String },
    // What the agent was told, so its words can be checked against it.
    message: { type: String },
    ms: { type: Number },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

/** One customer call to the support number. */
const inboundCallSchema = new mongoose.Schema(
  {
    // Random per-call credential: every tool request must carry it, and it
    // stops working when the call ends.
    sessionId: { type: String, required: true, unique: true, select: false },
    interactionId: { type: String },
    phone: { type: String },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    // In the order they were read to the caller ("the second one").
    bookingIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    // Why the caller was turned away at the start; no tool works then.
    blocked: { type: String, enum: ["unknown_number", "finding_driver", "trip_started", "no_active_booking", "call_limit"] },
    // What the caller gave the right code for: "cancel", "pickup".
    verifiedFor: { type: [String], default: [] },
    status: { type: String, enum: ["active", "ended"], default: "active" },
    toolCalls: { type: [toolCallSchema], default: [] },
    transcript: { type: [turnSchema], default: [] },
    outcome: { type: String },
    summary: { type: String },
    durationSeconds: { type: Number },
    recordingUrl: { type: String },
    agentVersion: { type: Number },
    // Automatic quality checks, run once the transcript arrives.
    checks: { type: [{ _id: false, name: String, pass: Boolean, detail: String }], default: [] },
    flagged: { type: Boolean, default: false, index: true },
    endedAt: { type: Date },
    expiresAt: { type: Date, default: () => new Date(Date.now() + RETENTION_DAYS * 86400000) },
  },
  { timestamps: true }
);

inboundCallSchema.index(
  { interactionId: 1 },
  { unique: true, partialFilterExpression: { interactionId: { $type: "string" } } }
);
inboundCallSchema.index({ adminId: 1, createdAt: -1 });
inboundCallSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("InboundCall", inboundCallSchema);
