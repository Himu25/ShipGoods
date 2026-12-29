import express from "express";
import { authenticateToken } from "../middleware/index.js";
import getRedisClient from "../redisClient.js";
import { isLatLng } from "../services/fare.js";
import { searchPlaces } from "../services/googleMaps.js";

const router = express.Router();
const SEARCHES_PER_HOUR = 200; // per user; every Google search is billed
const NEARBY_METERS = 20000;

/** Address suggestions, nearest matches first. The app falls back to
 * OpenStreetMap when this answers with an error. */
router.get("/places/search", authenticateToken, async (req, res) => {
  const text = String(req.query.q || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (text.length < 3) return res.json({ places: [] });
  try {
    const key = `places:searches:${req.user.id}`;
    const redis = getRedisClient();
    const used = await redis.incr(key);
    if (used === 1) await redis.expire(key, 3600);
    if (used > SEARCHES_PER_HOUR) return res.status(429).json({ message: "Too many searches. Try again later." });

    const point = req.query.lat && req.query.lng ? [Number(req.query.lat), Number(req.query.lng)] : null;
    const near = isLatLng(point) ? { lat: point[0], lng: point[1], radius: NEARBY_METERS } : undefined;
    const places = await searchPlaces(text, near);
    if (!places) return res.status(503).json({ message: "Search is unavailable." });
    res.json({ places });
  } catch (error) {
    console.error("Place search failed:", error.message);
    res.status(503).json({ message: "Search is unavailable." });
  }
});

export default router;
