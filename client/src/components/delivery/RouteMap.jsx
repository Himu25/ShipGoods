import { useEffect, useRef, useState } from "react";
import { Marker, Popup, useMap } from "react-leaflet";
import { FiMaximize2, FiX } from "react-icons/fi";
import { vehicles, VehicleArt } from "./Vehicle";
import NearByCard, { distance } from "../NearByCard";
import BaseMap from "../map/BaseMap";
import { RouteLine } from "../map/LiveLayers";
import { pickupIcon, dropoffIcon, getVehicleIcon, DEFAULT_CENTER, INDIA_BOUNDS, ROUTE_LINE_STYLES } from "@/utils/mapIcons";
import s from "./Delivery.module.css";

function VehicleMarkers({ drivers, stops, type, preview }) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useEffect(() => {
    // BaseMap may have already fitted the pickup before this layer mounts.
    const syncZoom = () => setZoom(map.getZoom());
    syncZoom();
    map.on("zoomend", syncZoom);
    return () => map.off("zoomend", syncZoom);
  }, [map]);

  // Keep the actual stops legible when zooming out to a long route.
  // A pin extends 43 px above its geographic anchor, whereas each truck
  // is centred on its anchor. Include both the head and tip of each pin.
  const occupied = stops.flatMap(point => {
    const tip = map.project(point, zoom);
    return [tip, tip.subtract([0, 25])];
  });
  return drivers.map(driver => {
    const [lng, lat] = driver.currentLocation.coordinates;
    const point = [lat, lng];
    const position = map.project(point, zoom);
    if (occupied.some(p => p.distanceTo(position) < (preview ? 33 : 44))) return null;
    occupied.push(position);
    const model = driver.vehicleDetails.model || vehicles[type];
    const title = model + (driver.offline ? " · Offline" : " · " + distance(driver));
    return (
      <Marker key={driver._id || type + "-" + point.join(",")} position={point}
        icon={getVehicleIcon(type, driver.offline)} title={title} alt={title}
        interactive={!preview} keyboard={!preview}>
        <Popup><NearByCard driver={driver} /></Popup>
      </Marker>
    );
  });
}

function Overview({ pickup, dropoff, drivers, type, route, preview }) {
  const markers = drivers.filter(d => d.currentLocation?.coordinates?.length === 2);
  const stops = [pickup, dropoff].filter(Boolean);
  const nearby = markers.slice(0, 5).map(d => [...d.currentLocation.coordinates].reverse());
  const points = route ? [...stops, ...route.points] : (pickup && !dropoff ? [pickup, ...nearby] : stops);
  const key = [pickup, dropoff, route ? "road" : "", !dropoff && type, !dropoff && !!nearby.length].join("|");
  return (
    <BaseMap className={preview ? "sg-preview" : ""} center={stops[0] || DEFAULT_CENTER} zoom={stops.length ? 15 : 10}
      zoomAnimation={!preview} dragging={!preview} touchZoom={!preview} doubleClickZoom={!preview}
      keyboard={!preview} scrollWheelZoom={!preview} boxZoom={!preview}
      maxBounds={INDIA_BOUNDS} minZoom={4} fitPadding={preview ? (dropoff ? 78 : 46) : 62}
      animateFit={!preview} fitPoints={points} fitKey={key} fitMaxZoom={15} singleZoom={15}>
      <RouteLine points={route?.points} styles={ROUTE_LINE_STYLES} />
      <VehicleMarkers drivers={markers} stops={stops} type={type} preview={preview} />
      {pickup && <Marker position={pickup} icon={pickupIcon} title="Pickup" interactive={false} keyboard={false} zIndexOffset={500} />}
      {dropoff && <Marker position={dropoff} icon={dropoffIcon} title="Drop-off" interactive={false} keyboard={false} zIndexOffset={500} />}
    </BaseMap>
  );
}

export default function RouteMap(props) {
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef(null);
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 840px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 840px)");
    const sync = () => setCompact(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (expanded) dialog.current.showModal();
  }, [expanded]);

  return (
    <section className={s.map} aria-label="Delivery map">
      <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
        <defs>
          {Object.keys(vehicles).map(id => (
            <g id={"sg-vehicle-" + id} key={id}><VehicleArt type={id} /></g>
          ))}
        </defs>
      </svg>
      <div className={s.preview}>
        <Overview key={String(compact)} {...props} preview={compact} />
      </div>
      <button className={s.expand} onClick={() => setExpanded(true)}>
        <FiMaximize2 /> <span>Expand map</span>
      </button>
      <dialog ref={dialog} className={s.fullMap} onClose={() => setExpanded(false)} aria-label="Expanded map">
        {expanded && <Overview {...props} />}
        <button className={s.expand} onClick={() => dialog.current.close()}><FiX /> Back to booking</button>
      </dialog>
    </section>
  );
}
