import express from "express";
import { getPrice } from "../controllers/price.js";
import { authenticateToken } from "../middleware/index.js";

const router = express.Router();

router.post("/get-price", authenticateToken, getPrice);
export default router;
