"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  FiArrowRight,
  FiCalendar,
  FiChevronRight,
  FiPackage,
} from "react-icons/fi";
import { useSocket } from "@/context/SocketContext";
import { VehicleArt, vehicles } from "./delivery/Vehicle";
import RouteStops from "./delivery/RouteStops";
import s from "./Bookings.module.css";

const states = {
  pending: ["Pending", "pending"],
  accepted: ["Accepted", "active"],
  arrived: ["Arrived", "active"],
  collected: ["In transit", "active"],
  completed: ["Delivered", "delivered"],
  cancelled: ["Cancelled", "cancelled"],
  expired: ["Expired", "past"],
};

const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const fareFormat = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

function BookingTime({ value }) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()} title="India Standard Time">
      {dateFormat.format(date)} · {timeFormat.format(date).toLowerCase()}
    </time>
  );
}

function isActive(booking) {
  return ["pending", "accepted", "arrived", "collected"].includes(
    booking.status,
  );
}

function BookingCard({ booking }) {
  const { _id, vehicleType, price, distance, duration, status } = booking;
  const scheduled =
    booking.isScheduled && !booking.startedAt && status === "accepted";
  const [label, tone] = scheduled
    ? ["Scheduled", "active"]
    : booking.demo && status === "cancelled"
      ? ["Demo", "past"]
      : states[status] || ["Unknown", "past"];
  const tracking = isActive(booking) && !scheduled;
  const action = tracking ? "Track booking" : "View details";
  const metrics = [
    Number(distance) > 0 && Number(distance) + " km",
    Number(duration) > 0 &&
      Math.max(1, Math.round(Number(duration) / 60)) + " min",
  ].filter(Boolean);

  return (
    <article className={s.card}>
      <header className={s.cardHeader}>
        <div className={s.art} aria-hidden="true">
          {vehicles[vehicleType] ? (
            <svg viewBox="0 0 88 46">
              <VehicleArt type={vehicleType} />
            </svg>
          ) : (
            <FiPackage />
          )}
        </div>
        <div>
          <h2>{vehicles[vehicleType] || "Delivery"}{booking.demo && tracking && " · Demo"}</h2>
          <BookingTime value={booking.createdAt} />
        </div>
        <span className={s.status} data-tone={tone}>
          {label}
        </span>
      </header>

      <RouteStops
        pickup={booking.srcText || "Pickup"}
        dropoff={booking.destnText || "Drop-off"}
      />
      {booking.isScheduled && booking.scheduledTime && (
        <p className={s.schedule}>
          <FiCalendar aria-hidden="true" /> Scheduled for{" "}
          <BookingTime value={booking.scheduledTime} />
        </p>
      )}

      <footer className={s.footer}>
        <div>
          <strong>
            {Number(price) > 0 ? fareFormat.format(price) : "Fare unavailable"}
          </strong>
          {metrics.length > 0 && <p>{metrics.join(" · ")}</p>}
        </div>
        <Link
          href={"/user/bookings/" + _id}
          className={tracking ? s.primary : s.secondary}
          aria-label={action + " for booking " + String(_id).slice(-8)}
        >
          {action}{" "}
          {tracking ? (
            <FiArrowRight aria-hidden="true" />
          ) : (
            <FiChevronRight aria-hidden="true" />
          )}
        </Link>
      </footer>
    </article>
  );
}

export default function Bookings({ bookings, serverTime }) {
  const [filter, setFilter] = useState("All");
  const router = useRouter();
  const socket = useSocket();
  const active = bookings.filter(isActive);
  const visible =
    filter === "All"
      ? bookings
      : filter === "Active"
        ? active
        : bookings.filter((item) => !isActive(item));

  // Keep the list in sync when a driver accepts or a pending request expires.
  useEffect(() => {
    const refresh = () => router.refresh();
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    const deadlines = bookings
      .filter((item) => item.status === "pending" && item.offerExpiresAt)
      .map((item) => Date.parse(item.offerExpiresAt))
      .filter(Number.isFinite);
    const timer = deadlines.length
      ? setTimeout(
          refresh,
          Math.min(2147483647, Math.max(1000, Math.min(...deadlines) - serverTime + 500)),
        )
      : null;
    socket?.on("bookingAccepted", refresh);
    socket?.on("statusUpdated", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      socket?.off("bookingAccepted", refresh);
      socket?.off("statusUpdated", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [bookings, router, socket, serverTime]);

  return (
    <div className={s.page}>
      <header className={s.title}>
        <h1>My bookings</h1>
        {bookings.length > 0 && (
          <div className={s.filters} role="group" aria-label="Filter bookings">
            {["All", "Active", "Past"].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={filter === name}
                onClick={() => setFilter(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </header>
      {visible.length ? (
        <div className={s.list}>
          {visible.map((booking) => (
            <BookingCard key={booking._id} booking={booking} />
          ))}
        </div>
      ) : (
        <section className={s.empty}>
          <FiPackage size={34} aria-hidden="true" />
          <h2>
            {filter === "All"
              ? "No bookings yet"
              : "No " + filter.toLowerCase() + " bookings"}
          </h2>
          {filter === "Past" ? (
            <button className={s.secondary} onClick={() => setFilter("All")}>
              Show all bookings
            </button>
          ) : (
            <Link className={s.primary} href="/">
              Book a delivery <FiArrowRight aria-hidden="true" />
            </Link>
          )}
        </section>
      )}
    </div>
  );
}
