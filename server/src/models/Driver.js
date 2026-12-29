import mongoose from "mongoose";

const driverSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
  },
  licenseNumber: {
    type: String,
    required: true,
    trim: true,
  },
  isAvailable: {
    type: Boolean,
    default: true,
  },
  activeBookingId: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
  availableUntil: Date,
  lastOnlineAt: Date,
  availabilitySocketId: { type: String, select: false },
  currentLocation: {
    type: {
      type: String,
      enum: ["Point"],
      default: "Point",
    },
    coordinates: {
      type: [Number],
      default: [0, 0],
    },
  },
  adminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  vehicleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Vehicle",
  },
  // Exclude legacy demo records from live offers and customer maps.
  demo: {
    type: String,
    enum: ["filler", "bot"],
  },
  demoOwnerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    index: { sparse: true },
  },
});

driverSchema.index({ currentLocation: "2dsphere" });

const Driver = mongoose.model("Driver", driverSchema);
export default Driver;
