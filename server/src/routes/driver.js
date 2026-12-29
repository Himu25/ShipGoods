import express from "express";
import { body, validationResult } from "express-validator";
import { findNearbyDrivers, nearbyAvailability } from "../services/nearbyDrivers.js";
import { authenticateToken } from "../middleware/index.js";

const router = express.Router();

router.post(
  "/nearby-drivers",
  authenticateToken,
  [
    body("startLocation.latitude")
      .isFloat({ min: -90, max: 90 })
      .withMessage("Start location latitude must be between -90 and 90."),
    body("startLocation.longitude")
      .isFloat({ min: -180, max: 180 })
      .withMessage("Start location longitude must be between -180 and 180."),
    body("vehicleType").optional().isIn(["car", "truck", "bus", "motorcycle"]).withMessage("Invalid vehicle type."),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      const firstError = errors.array()[0];
      return res.status(400).json({ message: firstError.msg });
    }

    const { startLocation, vehicleType } = req.body;

    try {
      const lookup = req.body.includeOffline === true ? nearbyAvailability : findNearbyDrivers;
      const drivers = await lookup(startLocation, vehicleType);
      return res.json(drivers);
    } catch (error) {
      console.error(error);
      return res
        .status(500)
        .json({ message: "An error occurred while fetching nearby drivers." });
    }
  }
);

export default router;
