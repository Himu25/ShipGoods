import { calculateFare, FareError, signQuote } from "../services/fare.js";

export const getPrice = async (req, res) => {
  const { src, dest, vehicleType } = req.body;
  const trip = { src: [src?.lat, src?.lng], destn: [dest?.lat, dest?.lng], vehicleType };
  try {
    const fare = await calculateFare(trip);
    res.json({ data: { ...fare, quoteToken: signQuote({ ...trip, ...fare }) }, message: "Price calculated successfully" });
  } catch (error) {
    if (error instanceof FareError) return res.status(error.status).json({ code: error.code, message: error.message });
    console.error("Price error:", error.message);
    res.status(500).json({ message: "An error occurred while calculating the price." });
  }
};
