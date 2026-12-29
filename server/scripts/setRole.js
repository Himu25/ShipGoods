// Turns an existing customer account into a driver (with a vehicle) or an admin.
// Run from server/:  MONGO_URI="..." node scripts/setRole.js driver +91XXXXXXXXXX car
//                    MONGO_URI="..." node scripts/setRole.js admin  +91XXXXXXXXXX
// Set NEW_PASSWORD (and optionally NEW_NAME) to create the account if it doesn't exist.
import "dotenv/config";
import crypto from "node:crypto";
import mongoose from "mongoose";
import Booking from "../src/models/Booking.js";
import Driver from "../src/models/Driver.js";
import User from "../src/models/User.js";
import Vehicle from "../src/models/Vehicle.js";
import { loginPhone } from "../src/services/accountContact.js";

const MODELS = { car: "Swift Dzire", truck: "Tata Ace", motorcycle: "Honda Activa", bus: "Force Traveller" };

async function run() {
  const [role, rawPhone, type = "car"] = process.argv.slice(2);
  const phone = loginPhone(rawPhone);
  if (!["driver", "admin"].includes(role) || !phone || !Object.hasOwn(MODELS, type)) {
    throw new Error("Usage: node scripts/setRole.js driver|admin <phone> [car|truck|motorcycle|bus]");
  }
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const { host, name } = mongoose.connection;
  console.log(`Database: ${/^(127\.|localhost)/.test(host) ? "LOCAL" : "live"} (${name})`);

  let user = await User.findOne({ phone, phoneLogin: true });
  if (!user) {
    const password = process.env.NEW_PASSWORD || "";
    if (password.length < 6) throw new Error("No account with that phone number. Sign up first, or set NEW_PASSWORD (6+ characters).");
    user = await User.create({ name: process.env.NEW_NAME || "Test Driver", phone, phoneLogin: true, password });
    console.log("Account created.");
  }
  if (user.role === role) return console.log(`Already a ${role}. Nothing changed.`);
  if (user.role !== "user") throw new Error(`This account is already a ${user.role}. Use a different one.`);
  if (await Booking.exists({ userId: user._id, status: { $in: ["pending", "accepted", "arrived", "collected"] } })) {
    throw new Error("This customer has an active booking. Finish or cancel it first.");
  }

  if (role === "driver") {
    const admin = await User.findOne({ role: "admin" }).select("_id");
    const adminId = admin?._id || user._id;
    const driver = await Driver.create({ name: user.name, licenseNumber: `TEST-${crypto.randomInt(100000, 999999)}`, adminId });
    const vehicle = await Vehicle.create({
      type, model: MODELS[type], numberPlate: `DL01TS${crypto.randomInt(1000, 9999)}`, adminId, driverId: driver._id,
    });
    driver.vehicleId = vehicle._id;
    await driver.save();
    user.driverId = driver._id;
    console.log(`Vehicle: ${type}, ${vehicle.numberPlate}`);
  }
  user.role = role;
  await user.save();
  console.log(`Done. ${user.name} is now a ${role}. Log out and log in again with the same password.`);
}

try {
  await run();
} catch (error) {
  // Connection errors can contain the address, so only the short reason is shown.
  console.error("Failed:", String(error.message).replace(/mongodb(\+srv)?:\/\/\S+/g, "[address hidden]"));
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
