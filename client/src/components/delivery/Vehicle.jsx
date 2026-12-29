import { FiCheck } from "react-icons/fi";
import s from "./Delivery.module.css";

export const vehicles = { motorcycle: "Bike", car: "Car", truck: "Truck", bus: "Bus" };

export function VehicleArt({ type }) {
  const bike = type === "motorcycle";
  return (
    <g fill="none">
      <ellipse cx="44" cy="39" rx={bike ? 33 : 41} ry="3" fill="#102244" opacity=".12" />
      {type === "car" && <>
        <path d="M6 33v-9l4-3 13-2 12-9h20l13 11 11 3q5 2 4 9l-4 2H10Z" fill="#83b4ff" />
        <path d="M6 27h75l2 7H6Z" fill="#2859cc" />
        <path d="M29 20l8-8h8v8Zm19 0v-8h6l10 9Z" fill="#17365f" />
        <path d="M6 23h7v4H6Z" fill="#ff7a21" /><path d="M72 25h9v3h-6Z" fill="white" />
      </>}
      {type === "truck" && <>
        <rect x="5" y="5" width="49" height="28" rx="3" fill="#2059e5" />
        <path d="M5 21l47-10v4L5 27Z" fill="#ff851f" />
        <path d="M56 13h15l10 12v9H56Z" fill="#93bfff" />
        <path d="M61 16h9l7 9H61Z" fill="#163560" />
        <path d="M6 32h76v4H6Z" fill="#344664" /><path d="M76 28h6v3h-6Z" fill="#ff871e" />
      </>}
      {type === "bus" && <>
        <rect x="5" y="6" width="78" height="29" rx="6" fill="#76a8ff" />
        <path d="M5 24h78v7H5Z" fill="#2059e5" />
        {[9, 21, 33, 45, 57, 69].map(x => <rect key={x} x={x} y="10" width="10" height="11" rx="1" fill="#153461" />)}
        <path d="M5 30h78v3H5Z" fill="#ff851f" />
      </>}
      {bike && <>
        <path d="M22 32l13-14h18l-9 14H22Zm29-24h6l9 24" stroke="#273c60" strokeWidth="3.5" strokeLinejoin="round" />
        <path d="M17 16h25l7-4h9l-3 12-13 8-9-10-16-2Z" fill="#1a56ed" />
        <rect x="13" y="3" width="20" height="15" rx="2" fill="#ff851f" />
        <path d="M13 8h20" stroke="#ffdfae" strokeWidth="2" />
        <path d="M58 12h7v6h-5Z" fill="#ff851f" />
        <path d="M30 17h13" stroke="#172e53" strokeWidth="4" />
      </>}
      {(bike ? [22, 66] : [21, 68]).map(x => (
        <g key={x}>
          <circle cx={x} cy="33" r={bike ? 8 : 7} fill="#15294a" />
          <circle cx={x} cy="33" r={bike ? 4.8 : 3.4} fill="#c8dbf6" />
          <circle cx={x} cy="33" r="1.6" fill="#677e9f" />
        </g>
      ))}
    </g>
  );
}

export default function Vehicle({ type, onChange }) {
  return (
    <fieldset>
      <legend>Choose a vehicle</legend>
      <div className={s.vehicles}>
        {Object.entries(vehicles).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={type === id} onClick={() => onChange(id)}>
            {id === type && <FiCheck className={s.check} />}
            <svg viewBox="0 0 88 46" aria-hidden="true"><VehicleArt type={id} /></svg>
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
