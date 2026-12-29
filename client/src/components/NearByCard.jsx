import { vehicles } from "./delivery/Vehicle";
import s from "./delivery/Delivery.module.css";

export function distance(driver) {
  const km = driver.dist?.calculated;
  if (!Number.isFinite(km)) return "";
  return km < 1 ? Math.round(km * 1000) + " m" : km.toFixed(1) + " km";
}

export default function NearByCard({ driver }) {
  const { type, model } = driver.vehicleDetails;
  return (
    <div className={s.vehiclePopup}>
      <strong>{model || vehicles[type]}</strong>
      <span>{driver.offline ? "Offline · Last known area" : distance(driver) + " from pickup"}</span>
    </div>
  );
}
