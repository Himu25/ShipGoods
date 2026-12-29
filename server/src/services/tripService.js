import { haversineMeters, bearingDegrees, cardinalDirectionHi, pickupLatLng, destnLatLng } from "./geo.js";
import { fetchGoogleTrafficRoute, fetchNearbyLandmarks, reverseGeocodeArea } from "./googleMaps.js";

const OSRM = "https://router.project-osrm.org/route/v1/driving";

/** Real road route (distance + typical-road-speed duration) via OSRM —
 * free, keyless, already the proven pattern elsewhere in this codebase.
 * NOT live traffic — callers must say so if asked about traffic. */
export async function fetchRoadRoute(lat1, lng1, lat2, lng2) {
  const url = `${OSRM}/${lng1},${lat1};${lng2},${lat2}?overview=false`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    const route = data?.routes?.[0];
    if (data.code !== "Ok" || !route) return null;
    return { distanceMeters: route.distance, durationSeconds: route.duration };
  } catch {
    return null;
  }
}

export async function liveDriverLocation(driverId, redis) {
  if (!driverId) return null;
  const raw = await redis.get(`driver:${driverId}:location`);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function getVehicleDetails(booking) {
  const v = booking.vehicleId;
  if (!v) return { available: false };
  return { available: true, vehicleType: v.type, numberPlate: v.numberPlate, model: v.model };
}

export function getDriverDetails(booking) {
  const d = booking.driverId;
  if (!d) return { available: false };
  return { available: true, driverFirstName: String(d.name || "").trim().split(/\s+/)[0] || null };
}

function currentTarget(booking) {
  // Once goods are collected, the relevant point becomes the destination,
  // not the pickup.
  return booking.status === "collected"
    ? destnLatLng(booking.destn)
    : pickupLatLng(booking.src);
}

const DRIVER_MOVE_TOLERANCE_METERS = 10;
const DRIVER_MOVE_TREND_TTL_SEC = 20 * 60;

export async function getDriverLocation(booking, redis) {
  if (!booking.driverId) return { available: false };
  const loc = await liveDriverLocation(booking.driverId._id, redis);
  const target = currentTarget(booking);
  if (!loc || !target) return { available: false };

  const distanceMeters = Math.round(
    haversineMeters(loc.latitude, loc.longitude, target.lat, target.lng)
  );
  // Direction FROM the target TO the driver — "driver is north of pickup".
  const bearing = bearingDegrees(target.lat, target.lng, loc.latitude, loc.longitude);
  const ageSeconds = loc.updatedAt ? Math.round((Date.now() - loc.updatedAt) / 1000) : null;

  // Is the driver actually closing the gap, parked, or drifting off (e.g.
  // circling for parking)? Compared across calls, not within one — so the
  // first call in a conversation always comes back null.
  const moveKey = `driverMoveTrend:${booking._id}`;
  let movement = null;
  const prevRaw = await redis.get(moveKey);
  if (prevRaw) {
    try {
      const prevDistance = JSON.parse(prevRaw).distanceMeters;
      if (distanceMeters < prevDistance - DRIVER_MOVE_TOLERANCE_METERS) movement = "approaching";
      else if (distanceMeters > prevDistance + DRIVER_MOVE_TOLERANCE_METERS) movement = "moving_away";
      else movement = "stationary";
    } catch {
      /* ignore corrupt cache entry */
    }
  }
  await redis.set(moveKey, JSON.stringify({ distanceMeters }), "EX", DRIVER_MOVE_TREND_TTL_SEC);

  return {
    available: true,
    distanceMeters,
    direction: cardinalDirectionHi(bearing),
    ageSeconds,
    headingTo: booking.status === "collected" ? "destination" : "pickup",
    movement, // "approaching" | "moving_away" | "stationary" | null (first check this call)
  };
}

/** Traffic-aware first (Google Routes); OSRM is the fallback so this
 * keeps working if the key is missing or the call fails for any reason —
 * this must never become a hard failure. Returns null if both fail. */
export async function estimateRoute(fromLat, fromLng, toLat, toLng) {
  const google = await fetchGoogleTrafficRoute(fromLat, fromLng, toLat, toLng);
  if (google) {
    const etaMinutes = Math.max(1, Math.round(google.durationSeconds / 60));
    const normalEtaMinutes = google.staticDurationSeconds
      ? Math.max(1, Math.round(google.staticDurationSeconds / 60))
      : null;
    return {
      distanceMeters: Math.round(google.distanceMeters),
      etaMinutes,
      normalEtaMinutes,
      delayMinutes: normalEtaMinutes ? Math.max(0, etaMinutes - normalEtaMinutes) : null,
      trafficCondition: google.trafficCondition,
      via: google.via,
      congestion: google.congestion,
      liveTraffic: true,
      note: "Live traffic-aware estimate (Google Routes).",
    };
  }

  const route = await fetchRoadRoute(fromLat, fromLng, toLat, toLng);
  if (!route) return null;
  return {
    distanceMeters: Math.round(route.distanceMeters),
    etaMinutes: Math.max(1, Math.round(route.durationSeconds / 60)),
    normalEtaMinutes: null,
    delayMinutes: null,
    trafficCondition: "unknown",
    via: null,
    congestion: null,
    liveTraffic: false,
    note: "Estimate from distance and typical road speeds — not live traffic (traffic-aware source unavailable).",
  };
}

/** "3:42 pm" in India time, `minutes` from now. */
export function clockInMinutes(minutes) {
  return new Date(Date.now() + minutes * 60000).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export async function getDestinationETA(booking, redis) {
  if (!booking.driverId) return { available: false };
  const loc = await liveDriverLocation(booking.driverId._id, redis);
  const target = currentTarget(booking);
  if (!loc || !target) return { available: false };

  const route = await estimateRoute(loc.latitude, loc.longitude, target.lat, target.lng);
  if (!route) return { available: false };

  return {
    available: true,
    remainingMeters: route.distanceMeters,
    etaMinutes: route.etaMinutes,
    arrivalTime: clockInMinutes(route.etaMinutes),
    normalEtaMinutes: route.normalEtaMinutes,
    delayMinutes: route.delayMinutes,
    trafficCondition: route.trafficCondition,
    via: route.via,
    congestion: route.congestion,
    liveTraffic: route.liveTraffic,
    headingTo: booking.status === "collected" ? "destination" : "pickup",
    note: route.note,
  };
}

/** Why the trip is (or isn't) slow: live traffic on the driver's road to
 * the current target, compared with the usual time for that road. */
export async function getTrafficInfo(booking, redis) {
  const eta = await getDestinationETA(booking, redis);
  if (!eta.available) return { available: false };
  const jam = eta.congestion?.jamPercent ?? null;
  const slow = eta.congestion?.slowPercent ?? null;
  return {
    available: true,
    liveTraffic: eta.liveTraffic,
    trafficCondition: eta.trafficCondition,
    etaMinutes: eta.etaMinutes,
    normalEtaMinutes: eta.normalEtaMinutes,
    delayMinutes: eta.delayMinutes,
    arrivalTime: eta.arrivalTime,
    via: eta.via,
    jamPercent: jam,
    slowPercent: slow,
    headingTo: eta.headingTo,
  };
}

/** Where the driver is right now, in words a customer recognises: road,
 * area, a nearby landmark, how far and which side of the target, and
 * whether they are closing in, parked or moving away. */
export async function getDriverWhereabouts(booking, redis) {
  const where = await getDriverLocation(booking, redis);
  if (!where.available) return { available: false };
  const loc = await liveDriverLocation(booking.driverId._id, redis);
  const [place, landmarks] = await Promise.all([
    reverseGeocodeArea(loc.latitude, loc.longitude),
    fetchNearbyLandmarks(loc.latitude, loc.longitude, 4),
  ]);
  // Distinct names only (the Places list can repeat one complex).
  const names = [...new Set(landmarks.map((l) => l.name))];
  return {
    available: true,
    road: place?.road || null,
    // Without an exact address, the road of the nearest place that has one.
    nearRoad: landmarks.find((l) => l.road)?.road || null,
    area: place?.area || landmarks.find((l) => l.area)?.area || null,
    nearLandmark: names[0] || null,
    otherLandmarks: names.slice(1, 4).join(", ") || null,
    distanceMeters: where.distanceMeters,
    direction: where.direction,
    movement: where.movement,
    updatedSecondsAgo: where.ageSeconds,
    headingTo: where.headingTo,
  };
}
