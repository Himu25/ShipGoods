"use client";

import { useEffect, useRef, useState } from "react";
import s from "./Countdown.module.css";

const RADIUS = 34;
const LENGTH = 2 * Math.PI * RADIUS;

/** A ring counting down to `endsAt`. `clockOffset` is server time minus this
 * device's time, so a phone with a wrong clock still shows the right value. */
export default function Countdown({ endsAt, totalSeconds = 300, clockOffset = 0, onEnd, label, compact = false, children }) {
  const [now, setNow] = useState(null); // set after mount: server HTML has no clock
  const finish = useRef(onEnd);
  finish.current = onEnd;
  const end = Date.parse(endsAt);

  useEffect(() => {
    let ended = false;
    let timer;
    const tick = () => {
      const time = Date.now() + clockOffset;
      setNow(time);
      if (time >= end && !ended) {
        ended = true;
        clearInterval(timer);
        finish.current?.();
      }
    };
    timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [end, clockOffset]);

  if (!Number.isFinite(end)) return null;
  const left = now === null ? totalSeconds : Math.max(0, Math.ceil((end - now) / 1000));
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  if (compact) {
    return (
      <div className={s.compact} data-low={left <= 60}>
        <span>{children}</span>
        <strong role="timer" aria-label={`${label}: ${time}`}>{now === null ? "–:––" : time}</strong>
      </div>
    );
  }
  return (
    <div className={s.row} data-low={left <= 60}>
      <div className={s.ring} role="timer" aria-label={`${label}: ${time}`}>
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r={RADIUS} />
          <circle cx="40" cy="40" r={RADIUS} strokeDasharray={LENGTH}
            strokeDashoffset={LENGTH * (1 - Math.min(1, left / totalSeconds))} />
        </svg>
        <span aria-hidden="true">{now === null ? "" : time}</span>
      </div>
      <div className={s.text}>{children}</div>
    </div>
  );
}
