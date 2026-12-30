import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema(
  {
    distance: {
      type: Number,
    },
    duration: {
      type: Number,
    },
    offerExpiresAt: Date,
    startedAt: Date,
    arrivedTime: {
      type: Date,
    },
    collectedTime: {
      type: Date,
    },
    completedTime: {
      type: Date,
    },
    isScheduled: {
      type: Boolean,
      default: false,
    },
    scheduledTime: {
      type: Date,
      validate: {
        validator: function (v) {
          return !this.isScheduled || v != null;
        },
        message: (props) => `scheduledTime is required if isScheduled is true!`,
      },
    },
    srcText: {
      type: String,
    },
    destnText: {
      type: String,
    },
    src: {
      type: {
        type: String,
        enum: ["Point"],
        required: true,
      },
      coordinates: {
        type: [Number],
        required: true,
      },
    },
    destn: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
        required: false,
      },
      coordinates: {
        type: [Number],
        required: true,
      },
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Driver",
    },
    vehicleType: String,
    vehicleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vehicle",
    },
    price: {
      type: Number,
    },
    status: {
      type: String,
      enum: [
        "pending",
        "accepted",
        "arrived",
        "collected",
        "completed",
        "cancelled",
      ],
      default: "pending",
    },
    // Set only after Stripe confirms the money arrived (services/payments.js).
    paymentId: {
      type: String,
    },
    paymentIntentId: { type: String, select: false },
    paidAt: Date,
    paidAmount: Number,
    cancelledAt: Date,
    cancelledBy: { type: String, enum: ["customer", "driver"] },
    // The driver waited and no one came to the pickup.
    noShow: Boolean,
    cancelSource: { type: String, enum: ["app", "voice"] },
    cancellationFee: { type: Number, default: 0 },
    // Older bookings only; codes are now one-time (services/supportCodes.js).
    // Still declared so that it is never sent to anyone.
    supportCode: { type: String, select: false },
    // Served by a pretend driver (services/demoDriver.js); never charged.
    demo: Boolean,
    // [lat, lng] as first booked; set the first time the pickup moves.
    originalPickup: { type: [Number], default: undefined },
    rating: {
      type: Number,
    },
  },
  {
    timestamps: true,
  }
);

bookingSchema.index({ status: 1, vehicleType: 1, createdAt: -1 });
bookingSchema.index({ userId: 1, createdAt: -1 });

const Booking = mongoose.model("Booking", bookingSchema);
export default Booking;
