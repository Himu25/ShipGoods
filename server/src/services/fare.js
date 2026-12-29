// The only place a fare is calculated. Clients get a signed quote and send it
// back when booking, so the price can never be chosen by the browser.
import axios from "axios";
import jwt from "jsonwebtoken";
import { pricePerKm, surgcharge } from "../config/price.js";
import { haversineMeters } from "./geo.js";
import { fetchGoogleTrafficRoute } from "./googleMaps.js";
import { fetchRoadRoute } from "./tripService.js";

export const BASE_FARE = 500; // rupees
const WEATHER_TIMEOUT_MS = 3000;
const QUOTE_TTL = "15m";

export class FareError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function isLatLng(coords) {
  return (
    Array.isArray(coords) &&
    coords.length === 2 &&
    coords.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    Math.abs(coords[0]) <= 90 &&
    Math.abs(coords[1]) <= 180
  );
}

/** Hour of day in India, whatever timezone the server runs in. */
export function indiaHour(at = new Date()) {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(at)
  );
}

export const isNight = (at) => {
  const hour = indiaHour(at);
  return hour >= 20 || hour < 6;
};

/** OpenWeather current conditions; false (no surcharge) on any failure. */
async function isRaining([lat, lon]) {
  const appid = process.env.WEATHER_API_KEY;
  if (!appid) return false;
  try {
    const { data } = await axios.get("https://api.openweathermap.org/data/2.5/weather", {
      params: { lat, lon, appid, units: "metric" },
      timeout: WEATHER_TIMEOUT_MS,
    });
    return (data.weather || []).some((condition) => condition.main?.toLowerCase() === "rain");
  } catch (error) {
    console.error("Error fetching weather data:", error.message);
    return false;
  }
}

/** Pure price rule: base + per km, then each surcharge on the running total. */
export function priceFor({ distanceKm, vehicleType, night, rain }) {
  let price = BASE_FARE + pricePerKm[vehicleType] * distanceKm;
  const surcharges = [];
  const add = (name, rate) => {
    price += price * rate;
    surcharges.push({ name, percent: Math.round(rate * 100) });
  };
  if (distanceKm > 100) add("long distance", surgcharge["dist>100"]);
  if (night) add("night", surgcharge.night);
  if (rain) add("rain", surgcharge.rain);
  return { price: Number(price.toFixed(2)), surcharges };
}

/** Road distance measured by us. OSRM first: it is free and is the route the
 * booking map draws; Google covers an OSRM outage. */
export async function measureRoute(src, destn) {
  const route = (await fetchRoadRoute(...src, ...destn)) || (await fetchGoogleTrafficRoute(...src, ...destn));
  if (!route) throw new FareError("route_unavailable", "Couldn't find a road route. Please try again.", 503);
  return { distanceKm: Number((route.distanceMeters / 1000).toFixed(2)), durationSeconds: Math.round(route.durationSeconds) };
}

export async function calculateFare({ src, destn, vehicleType, at = new Date() }) {
  if (!isLatLng(src) || !isLatLng(destn)) {
    throw new FareError("invalid_location", "Pickup and drop-off need valid coordinates.");
  }
  if (!Object.hasOwn(pricePerKm, vehicleType)) throw new FareError("invalid_vehicle", "Choose a valid vehicle.");
  if (haversineMeters(...src, ...destn) < 10) {
    throw new FareError("same_location", "Choose different pickup and drop-off locations.");
  }
  const [route, rain] = await Promise.all([measureRoute(src, destn), isRaining(src)]);
  return { ...route, ...priceFor({ distanceKm: route.distanceKm, vehicleType, night: isNight(at), rain }) };
}

// A separate key: a fare quote must never verify as a login token.
const quoteKey = () => `${process.env.JWT_SECRET}:fare-quote`;

export function signQuote({ src, destn, vehicleType, price, distanceKm, durationSeconds }) {
  return jwt.sign({ src, destn, vehicleType, price, distanceKm, durationSeconds }, quoteKey(), { expiresIn: QUOTE_TTL });
}

/** The fare behind a quote, if it is ours, fresh and for this exact trip. */
export function readQuote(token, { src, destn, vehicleType }) {
  let quote;
  try {
    quote = jwt.verify(String(token || ""), quoteKey());
  } catch {
    throw new FareError("fare_expired", "This fare has expired. Please check the new fare.", 409);
  }
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  if (!same(quote.src, src) || !same(quote.destn, destn) || quote.vehicleType !== vehicleType) {
    throw new FareError("fare_expired", "The trip changed. Please check the new fare.", 409);
  }
  return quote;
}
