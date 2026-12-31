import { VehicleArt } from "./delivery/Vehicle";
import s from "./LoginPreview.module.css";

// The road route from Connaught Place to Karol Bagh, in the pixels of
// /brand/login-map.webp (960 by 1120). The truck stands where the two meet.
const driven = "M724.8 850L719.3 819.1L730.8 790.8L500.8 641.8";
const ahead = "M500.8 641.8L473.6 611.4L387.7 567.8L371.9 562.1L365.7 565.1L359 563.4L353.4 547.9L280 495.5L229.8 465.2L248.6 434.5L241.1 430";
const truck = [500.8, 641.8];

function Pin({ at: [x, y], dropoff }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        d="M0 0C-6-10-20-17-20-32A20 20 0 0 1 20-32C20-17 6-10 0 0Z"
        className={dropoff ? s.dropoff : s.pickup}
      />
      {dropoff
        ? <rect x="-7" y="-39" width="14" height="14" rx="3" fill="white" />
        : <circle cy="-32" r="7" fill="white" />}
    </g>
  );
}

/** A still of a delivery under way, shown beside the login form. */
export default function LoginPreview() {
  return (
    <>
      <div className={s.map}>
        <svg viewBox="0 0 960 1120">
          <path className={s.driven} d={driven} />
          <path className={s.ahead} d={ahead} />
          <Pin at={[724.8, 850]} />
          <Pin at={[241.1, 430]} dropoff />
          <g transform={`translate(${truck.join(" ")})`}>
            <circle r="42" className={s.halo} />
            <g transform="scale(-.7 .7) translate(-44 -22)"><VehicleArt type="truck" /></g>
          </g>
        </svg>
      </div>
      <div className={s.footer}>
        <div className={s.card}>
          <div>
            <p className={s.status}>Out for delivery</p>
            <p className={s.note}>Connaught Place to Karol Bagh</p>
          </div>
          <p className={s.eta}><strong>3 min</strong> to drop-off</p>
        </div>
        <p className={s.credit}>Map data © OpenStreetMap, OpenMapTiles</p>
      </div>
    </>
  );
}
