"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, Marker, useMap } from "react-leaflet";
import { FiMaximize2, FiX } from "react-icons/fi";
import s from "./Tracking.module.css";
import { useSocket } from "@/context/SocketContext";
import BaseMap from "../map/BaseMap";
import { RemainingRoute, RouteLine, SmoothMarker, useRoadRoute } from "../map/LiveLayers";
import { bearingDegrees, haversineMeters, projectOnRoute, toLatLng } from "@/utils/geo";
import {
  pickupIcon,
  dropoffIcon,
  getLiveVehicleIcon,
  BOT_ROUTE_LINE_STYLES,
  DEFAULT_CENTER,
  ROUTE_LINE_STYLES,
} from "@/utils/mapIcons";

const TERMINAL_STATUSES = ["completed", "cancelled"];
const STALE_AFTER_MS = 15000; // no signal (push or poll reply) in 15s -> flag it
const JITTER_DEGREES = 0.00002; // ~2m; smaller moves are GPS noise

const PREVIEW_PADDING = { side: 38, top: 110, bottom: 48 };
const WARNING_PADDING = { ...PREVIEW_PADDING, bottom: 90 };
const FULL_PADDING = { side: 62, top: 60, bottom: 64 };

// A pin is anchored at its tip, 25px below its centre. Switch to a ring
// at the same coordinate if the vehicle would cover the pin at this zoom.
function StopMarker({ point, vehicle, dropoff = false }) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useEffect(() => {
    const sync = () => setZoom(map.getZoom());
    sync();
    map.on("zoomend", sync);
    return () => map.off("zoomend", sync);
  }, [map]);

  if (!point) return null;
  if (vehicle) {
    const car = map.project(vehicle, zoom);
    const tip = map.project(point, zoom);
    if (car.distanceTo(tip) < 32 || car.distanceTo(tip.subtract([0, 25])) < 46) {
      return (
        <CircleMarker center={point} radius={27} interactive={false}
          pathOptions={{ color: dropoff ? "#f05b49" : "#09a477", weight: 3, fillOpacity: 0.18 }} />
      );
    }
  }
  return <Marker position={point} icon={dropoff ? dropoffIcon : pickupIcon}
    title={dropoff ? "Drop-off" : "Pickup"} interactive={false} keyboard={false} />;
}

const DriverTracking = ({ booking }) => {
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef(null);
  const expandButton = useRef(null);
  const preview = compact && !expanded;
  useEffect(() => {
    const media = window.matchMedia("(max-width: 900px)");
    const resize = () => setCompact(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    dialog.current.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [expanded]);

  const [driverPos, setDriverPos] = useState(null);
  const [serverStale, setServerStale] = useState(false);
  const [noSignal, setNoSignal] = useState(false);
  const [rerouteTick, setRerouteTick] = useState(0);
  const prevLoc = useRef(null);
  const lastSeenAt = useRef(null);
  const carPosRef = useRef(null);
  const socket = useSocket();
  const isBot = booking?.driverId?.demo === "bot";
  const requestReroute = useCallback(() => setRerouteTick((n) => n + 1), []);

  const pickup = useMemo(() => toLatLng(booking?.src?.coordinates), [booking?.src?.coordinates]);
  const dropoff = useMemo(() => toLatLng(booking?.destn?.coordinates), [booking?.destn?.coordinates]);

  const goingToDropoff = booking?.status === "collected";
  const arrived = booking?.status === "arrived";
  const pending = booking?.status === "pending";
  const target = goingToDropoff || pending ? dropoff : pickup;
  const phaseKey = [booking._id, booking.status, target?.join(",")].join("|");

  // Fetched once per phase and on re-route, never per GPS tick.
  const driverLatLng = useMemo(() => {
    if (pending) return pickup;
    return driverPos ? [driverPos.latitude, driverPos.longitude] : null;
  }, [pending, pickup, driverPos]);
  const route = useRoadRoute(arrived ? null : driverLatLng, target, `${phaseKey}|${rerouteTick}`);

  useEffect(() => {
    if (!socket || !booking?.driverId?._id) return;
    // Don't keep polling/listening once the trip is actually over — the
    // driver may already be en route to (or mid-tracking for) their next
    // rider, and we'd otherwise keep showing that unrelated movement here.
    if (TERMINAL_STATUSES.includes(booking?.status)) return;

    const driverId = booking.driverId._id;
    socket.emit("requestDriverLocation", driverId);

    const handleLocationUpdate = (location) => {
      if (typeof location?.latitude !== "number" || typeof location?.longitude !== "number") {
        return;
      }

      // Record "we heard something" before the jitter filter below can
      // bail out early — a stationary driver still counts as live signal,
      // only a driver app that stops sending anything at all should trip
      // the no-signal warning.
      lastSeenAt.current = Date.now();
      setServerStale(!!location.stale);
      setNoSignal(false);

      const prev = prevLoc.current;
      if (
        prev &&
        Math.abs(prev.latitude - location.latitude) < JITTER_DEGREES &&
        Math.abs(prev.longitude - location.longitude) < JITTER_DEGREES
      ) {
        return;
      }

      let heading = location.heading;
      if (typeof heading !== "number" || Number.isNaN(heading)) {
        heading = prev
          ? bearingDegrees(prev.latitude, prev.longitude, location.latitude, location.longitude)
          : 0;
      }

      const next = { latitude: location.latitude, longitude: location.longitude, heading };
      prevLoc.current = next;
      setDriverPos(next);
    };

    socket.on("locationUpdate", handleLocationUpdate);
    const intervalId = setInterval(() => socket.emit("requestDriverLocation", driverId), 2000);

    // A frozen marker and a dead feed look identical without this — check
    // periodically whether *anything* has arrived recently (push or poll
    // reply) regardless of the TTL-driven `stale` flag the server sends.
    const watchdogId = setInterval(() => {
      setNoSignal(!!lastSeenAt.current && Date.now() - lastSeenAt.current > STALE_AFTER_MS);
    }, 5000);

    return () => {
      clearInterval(intervalId);
      clearInterval(watchdogId);
      socket.off("locationUpdate", handleLocationUpdate);
    };
  }, [socket, booking?.driverId?._id, booking?.status]);

  // Fit only the road ahead. The compact map zooms in as the remaining
  // distance halves, while an expanded map stays where the user moved it.
  const fitPoints = useMemo(() => {
    const points = [target, driverLatLng].filter(Boolean);
    const road = route?.points;
    if (!driverLatLng || !road || road.length < 2) return points;
    const start = pending ? 0 : projectOnRoute(road, ...driverLatLng, 0).index + 1;
    return points.concat(road.slice(start));
  }, [target, driverLatLng, pending, route]);
  const distance = !pending && target && driverLatLng
    ? haversineMeters(...driverLatLng, ...target) : null;
  const zoomStep = preview && distance != null ? Math.floor(Math.log2(Math.max(32, distance))) : 0;
  const lost = serverStale || noSignal;
  const warning = !driverPos ? "Waiting for driver location" : lost ? "Showing last known location" : null;
  const heading = pending ? "Delivery route" : goingToDropoff ? "Heading to drop-off"
    : arrived ? "Driver has arrived" : "Heading to pickup";
  const destination = goingToDropoff || pending ? booking.destnText : booking.srcText;
  const reserveWarning = preview && !pending && !!warning;
  const fitKey = [phaseKey, !!driverPos, !!route, rerouteTick, zoomStep, reserveWarning].join("|");

  const map = (
    <div className={s.canvas}>
      <BaseMap
        key={preview ? "preview" : "interactive"}
        dragging={!preview} touchZoom={!preview} doubleClickZoom={!preview}
        boxZoom={!preview} keyboard={!preview} scrollWheelZoom={!preview}
        center={target || DEFAULT_CENTER}
        zoom={13}
        fitPoints={fitPoints}
        fitKey={fitKey}
        fitPadding={reserveWarning ? WARNING_PADDING : preview ? PREVIEW_PADDING : FULL_PADDING}
        fitMaxZoom={18}
        zoomSnap={0.25}
        zoomAnimation={!preview}
        animateFit={false}
      >
        {pending && <RouteLine points={route?.points} styles={ROUTE_LINE_STYLES} />}
        {!pending && !arrived && (
          <RemainingRoute
            route={route?.points}
            posRef={carPosRef}
            styles={isBot ? BOT_ROUTE_LINE_STYLES : ROUTE_LINE_STYLES}
            onOffRoute={requestReroute}
          />
        )}

        <SmoothMarker
          target={driverPos}
          icon={getLiveVehicleIcon(booking.vehicleId?.type || booking.vehicleType, isBot)}
          posRef={carPosRef}
        />

        {!goingToDropoff && <StopMarker point={pickup} vehicle={pending ? null : driverLatLng} />}
        {(goingToDropoff || pending) && <StopMarker point={dropoff} vehicle={pending ? null : driverLatLng} dropoff />}
      </BaseMap>

      {preview && (
        <button ref={expandButton} type="button" className={s.expand} aria-label="Expand map" onClick={() => setExpanded(true)}>
          <FiMaximize2 />
        </button>
      )}
      {!expanded && !pending && warning && (
        <div className={s.signal} role="status">
          <div className={`sg-map-pill${lost ? " sg-map-pill--warn" : ""}`}>
            <span className="sg-map-pill__dot" />{warning}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className={preview ? s.preview : s.canvas}>
      {!expanded && map}
      <dialog ref={dialog} className={s.fullscreen} aria-label="Delivery map" onClose={() => {
        setExpanded(false);
        requestAnimationFrame(() => expandButton.current?.focus({ preventScroll: true }));
      }}>
        {expanded && (
          <>
            <div className={s.mapHeader}>
              <div>
                {heading}
                <p role="status">{(!pending && warning) || destination}</p>
              </div>
              <button type="button" className={s.expand} aria-label="Close map" onClick={() => dialog.current.close()}>
                <FiX />
              </button>
            </div>
            {map}
          </>
        )}
      </dialog>
    </div>
  );
};

export default DriverTracking;
