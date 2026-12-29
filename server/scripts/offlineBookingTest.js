// Manual two-browser test. Never connect this fixture to a deployed service.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Driver from "../src/models/Driver.js";
import Vehicle from "../src/models/Vehicle.js";
import auth from "../src/routes/auth.js";
import bookings from "../src/routes/booking.js";
import drivers from "../src/routes/driver.js";
import price from "../src/routes/price.js";
import { initializeSocket, getIO } from "../src/services/socketService.js";
import getRedisClient from "../src/redisClient.js";

if (process.env.NODE_ENV === "production") throw new Error("Local testing only.");
const dbName = "shipgoods_sandbox_" + randomUUID().replaceAll("-", "");
process.env.JWT_SECRET = randomUUID();
process.env.VOICE_CALLS_ENABLED = "false";
process.env.REDIS_URL = "redis://127.0.0.1:6379";
process.env.WEATHER_API_KEY = "";
const origin = "http://127.0.0.1:3011";
const app = express();
app.use(cors({ origin }));
app.use(express.json());
app.use("/api", auth, drivers, price, bookings);
const server = createServer(app);
const redis = getRedisClient();
redis.options.keyPrefix = dbName + ":";
await redis.ping();
await mongoose.connect("mongodb://127.0.0.1:27017/" + dbName);
await Promise.all([Driver.init(), Vehicle.init(), User.init()]);

const password = "LocalRide15";
const customer = await User.create({
  name: "Test customer", phone: "+12025550170", phoneLogin: true, password,
});
const adminId = new mongoose.Types.ObjectId();
const lat = Number(process.argv[2] || 24.685);
const lng = Number(process.argv[3] || 83.065);
const offsets = [[-0.008, 0.003], [-0.004, -0.002], [0.004, 0.003], [0.005, -0.003], [0.009, 0.002]];
for (let i = 1; i <= offsets.length; i++) {
  const [dx, dy] = offsets[i - 1];
  const driver = await Driver.create({
    adminId, name: "Test driver " + i, licenseNumber: "LOCAL-TEST-" + i,
    currentLocation: { type: "Point", coordinates: [lng + dx, lat + dy] },
    lastOnlineAt: new Date(),
  });
  const vehicle = await Vehicle.create({
    adminId, driverId: driver.id, model: "Test truck " + i, type: "truck", numberPlate: "TEST-" + i,
  });
  driver.vehicleId = vehicle._id;
  await driver.save();
  await User.create({
    name: driver.name, phone: "+1202555017" + i, phoneLogin: true,
    role: "driver", driverId: driver.id, password,
  });
}

initializeSocket(server, redis, origin);
server.listen(3010, "127.0.0.1", () => {
  console.log("Local test API ready. Voice and payments disabled.");
  console.log("Customer", customer.phone, "Drivers +12025550171 through +12025550175");
  console.log("Local test password", password);
});

async function shutdown() {
  await getIO().close();
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  redis.disconnect();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
