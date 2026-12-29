import s from "./RouteStops.module.css";

export default function RouteStops({ pickup, dropoff }) {
  return (
    <dl className={s.route}>
      <div><dt>Pickup</dt><dd>{pickup || "—"}</dd></div>
      <div><dt>Drop-off</dt><dd>{dropoff || "—"}</dd></div>
    </dl>
  );
}
