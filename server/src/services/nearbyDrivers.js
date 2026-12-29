import Driver from "../models/Driver.js";

// Match the radius used by the driver's pending-offer feed.
export const PICKUP_RADIUS_M = 15000;
const PRESENCE_MS = 45000;
const RECENT_ACTIVITY_MS = 24 * 60 * 60 * 1000;

// Legacy seed scripts set a license prefix without setting the demo flag.
function eligibleDriver() {
  return {
    isAvailable: true,
    activeBookingId: null,
    demo: { $exists: false },
    licenseNumber: { $not: /^(SEED-|CABSEED-)/ },
  };
}

export function takingOffers() {
  return { ...eligibleDriver(), availableUntil: { $gt: new Date() } };
}

// Only an authenticated driver's jobs screen can publish availability.
// An expired heartbeat makes the truck ineligible even if disconnect was lost.
export async function publishAvailability(driverId, socketId, latitude, longitude) {
  const result = await Driver.updateOne(
    { _id: driverId, ...eligibleDriver(), vehicleId: { $ne: null } },
    { currentLocation: { type: "Point", coordinates: [longitude, latitude] },
      lastOnlineAt: new Date(), availableUntil: new Date(Date.now() + PRESENCE_MS), availabilitySocketId: socketId }
  );
  return result.matchedCount === 1;
}

export function withdrawAvailability(driverId, socketId) {
  return Driver.updateOne(
    { _id: driverId, availabilitySocketId: socketId },
    { $unset: { availableUntil: 1, availabilitySocketId: 1 } }
  );
}

// A single lookup can supply alternatives, but dispatch always requests one type.
function nearbyPipeline({ latitude, longitude }, vehicleType, query) {
  return [
    {
      $geoNear: {
        near: { type: "Point", coordinates: [Number(longitude), Number(latitude)] },
        distanceField: "dist.calculated",
        maxDistance: PICKUP_RADIUS_M,
        spherical: true,
        query,
      },
    },
    { $lookup: { from: "vehicles", localField: "vehicleId", foreignField: "_id", as: "vehicleDetails" } },
    { $unwind: "$vehicleDetails" },
    ...(vehicleType ? [{ $match: { "vehicleDetails.type": vehicleType } }] : []),
  ];
}

const liveFields = {
  _id: 1,
  currentLocation: 1,
  "vehicleDetails.model": 1,
  "vehicleDetails.type": 1,
  "dist.calculated": { $round: [{ $divide: ["$dist.calculated", 1000] }, 2] },
};

export function findNearbyDrivers(location, vehicleType) {
  return Driver.aggregate([
    ...nearbyPipeline(location, vehicleType, takingOffers()),
    { $project: liveFields },
  ]);
}

// Return approximate last-known positions only. Keep driver identifiers,
// vehicle information beyond type and exact GPS out of offline markers.
export async function nearbyAvailability(location, vehicleType) {
  const now = new Date();
  const live = { availableUntil: { $gt: now } };
  const recent = { lastOnlineAt: { $gte: new Date(now.getTime() - RECENT_ACTIVITY_MS) } };
  const [result] = await Driver.aggregate([
    ...nearbyPipeline(location, vehicleType, { ...eligibleDriver(), $or: [live, recent] }),
    { $facet: {
      online: [{ $match: live }, { $project: liveFields }],
      offline: [
        { $match: { $nor: [live] } },
        { $project: {
          _id: 0,
          "vehicleDetails.type": 1,
          offline: { $literal: true },
          "currentLocation.coordinates": {
            $map: { input: "$currentLocation.coordinates", as: "coord", in: { $round: ["$$coord", 3] } },
          },
        } },
      ],
    } },
  ]);
  return result;
}
