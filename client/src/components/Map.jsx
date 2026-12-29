"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDispatch } from "react-redux";
import Link from "next/link";
import axios from "axios";
import { FiArrowRight, FiCalendar, FiClock, FiCrosshair, FiEdit2, FiRepeat } from "react-icons/fi";
import { isInIndia } from "@/utils/mapIcons";
import { logout } from "@/store/authSlice";
import { Address, describePoint, PinPicker } from "./delivery/Address";
import RouteStops from "./delivery/RouteStops";
import RouteMap from "./delivery/RouteMap";
import Vehicle, { VehicleArt, vehicles } from "./delivery/Vehicle";
import { api, useDelivery } from "./delivery/useDelivery";
import s from "./delivery/Delivery.module.css";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });
const empty = { text: "" };

function nextMinute() {
  const date = new Date(Date.now() + 60000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function Delivery() {
  const [pickup, setPickup] = useState(empty);
  const [dropoff, setDropoff] = useState(empty);
  const [pin, setPin] = useState("");
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState("");
  const [here, setHere] = useState(null); // where the customer is, even if they pick another address
  const [type, setType] = useState("truck");
  const [scheduled, setScheduled] = useState(false);
  const [time, setTime] = useState("");
  const [review, setReview] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [created, setCreated] = useState("");
  const gpsRequest = useRef(0);
  const submitting = useRef(false);
  const startField = useRef(null);
  const endField = useRef(null);
  const timeField = useRef(null);
  const heading = useRef(null);
  const workspace = useRef(null);
  const vehicleOptions = useRef(null);
  const router = useRouter();
  const dispatch = useDispatch();
  const { drivers, route, fare, same, distance, duration } = useDelivery(pickup.point, dropoff.point, type);
  const invalidTime = scheduled && !(Date.parse(time) > Date.now());
  const signedOut = expired || [401, 403].includes(drivers.error);

  function changePickup(place) {
    ++gpsRequest.current;
    setLocating(false);
    setGpsError("");
    setError("");
    setPickup(place);
  }

  function locate() {
    const request = ++gpsRequest.current;
    setGpsError("");
    setLocating(true);
    function fail(message) {
      if (request !== gpsRequest.current) return;
      setLocating(false);
      setGpsError(message);
    }
    const unavailable = "Location unavailable. Enter your pickup or use the map pin.";
    if (!navigator.geolocation) return fail(unavailable);
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      const point = [coords.latitude, coords.longitude];
      if (isInIndia(...point)) setHere(point);
      if (request !== gpsRequest.current) return;
      const place = isInIndia(...point) && await describePoint(point);
      if (request !== gpsRequest.current) return;
      if (place) changePickup(place);
      else fail("Select a pickup in India.");
    }, () => fail(unavailable), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 });
  }

  useEffect(() => {
    locate();
    return () => { ++gpsRequest.current; };
  }, []);

  // Move focus only once React has mounted the next step.
  const focusAfterChange = useRef(null);
  useLayoutEffect(() => {
    const target = focusAfterChange.current;
    if (!target) return;
    focusAfterChange.current = null;
    target.current?.focus({ preventScroll: true });
    if (target === heading && review) {
      // Return to the route overview after editing lower fields on a phone.
      workspace.current.scrollTop = 0;
      heading.current.closest("header").scrollIntoView({ block: "nearest" });
      return;
    }
    target.current?.scrollIntoView({ block: target === heading ? "nearest" : "center" });
  }, [review, scheduled]);

  function showReview(next) {
    if (review !== next) focusAfterChange.current = heading;
    setReview(next);
    setError("");
  }

  function chooseTime() {
    if (scheduled && !review) {
      timeField.current?.focus();
      timeField.current?.scrollIntoView({ block: "center" });
      return;
    }
    focusAfterChange.current = timeField;
    setScheduled(true);
    setReview(false);
  }

  async function submit() {
    if (submitting.current || !fare.data || !drivers.data) return;
    if (scheduled && !(Date.parse(time) > Date.now())) {
      chooseTime();
      return;
    }
    submitting.current = true;
    setSending(true);
    setError("");
    try {
      const { data } = await axios.post(api + "booking/create", {
        quoteToken: fare.data.quoteToken, vehicleType: type, waitForDriver: !drivers.data.length,
        src: { coordinates: pickup.point }, destn: { coordinates: dropoff.point },
        srcText: pickup.text, destnText: dropoff.text, isScheduled: scheduled,
        scheduledTime: scheduled ? new Date(time).toISOString() : undefined,
      }, { timeout: 15000 });
      const href = "/user/bookings/" + data.booking._id;
      setCreated(href);
      router.replace(href);
    } catch (err) {
      const status = err.response?.status;
      if (status === 401 || status === 403) setExpired(true);
      else if (err.response?.data?.code === "fare_expired") {
        fare.retry();
        setError("The fare was refreshed. Check it and confirm again.");
      } else if (status === 409) {
        showReview(false);
        focusAfterChange.current = vehicleOptions;
        drivers.retry();
      } else if (status === 400) setError(err.response.data?.message || "Check your booking details.");
      else setError("We couldn’t confirm the request. Check My bookings before trying again.");
      submitting.current = false;
    } finally {
      setSending(false);
    }
  }

  function focusAddress(ref) {
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  }

  function action() {
    if (signedOut) return ["Log in again", () => { dispatch(logout()); router.replace("/login"); }];
    if (created) return ["Opening tracking…"];
    if (sending) return ["Sending request…"];

    if (locating && pickup.point) return ["Updating pickup…"];
    if (!pickup.point) return ["Book ride", () => focusAddress(startField)];
    if (!dropoff.point) return ["Book ride", () => focusAddress(endField)];
    if (same) return ["Change drop-off", () => focusAddress(endField)];
    if (route.error) return ["Retry route", route.retry];
    if (fare.error) return ["Retry estimate", fare.retry];
    if (route.loading || fare.loading) return ["Calculating fare…"];
    if (invalidTime) return ["Set pickup time", chooseTime];
    if (drivers.loading) return ["Checking vehicles…"];
    if (drivers.error) return ["Try again", drivers.retry];
    if (review) return ["Confirm ride", submit];
    return ["Book ride", () => showReview(true)];
  }

  const [label, handle] = action();
  function changeVehicle(value) {
    setType(value);
    setError("");
  }
  const problem = signedOut ? "Your session expired. Log in to continue."
    : same ? "Choose different pickup and drop-off locations."
    : route.error ? "No road route found. Retry or adjust the addresses."
    : fare.error ? "Couldn’t load the fare. Please retry."
    : review && drivers.error ? "Couldn’t check availability. Try again."
    : error;

  return (
    <div className={s.layout} data-review={review}>
      <div className={s.workspace} ref={workspace}>
        <aside className={s.panel} aria-label="Booking">
          <div className={s.content}>
            <header className={s.heading}>
              {!review && <div className={s.eyebrow}>Domestic shipping</div>}
              <h1 ref={heading} tabIndex={-1}>{review ? "Review delivery" : "Book a delivery"}</h1>
              {review && (
                <button className={s.edit} aria-label="Edit delivery" disabled={sending || !!created} onClick={() => showReview(false)}>
                  <FiEdit2 aria-hidden="true" /> Edit
                </button>
              )}
            </header>
            {review ? (
              <div className={s.summary}>
                <RouteStops pickup={pickup.text} dropoff={dropoff.text} />
                <dl className={s.reviewOptions}>
                  <div className={s.reviewVehicle}>
                    <dt>Vehicle</dt>
                    <dd><svg viewBox="0 0 88 46" aria-hidden="true"><VehicleArt type={type} /></svg>{vehicles[type]}</dd>
                  </div>
                  <div className={s.reviewTime}>
                    <dt>Pickup time</dt>
                    <dd>
                      {scheduled ? <FiCalendar aria-hidden="true" /> : <FiClock aria-hidden="true" />}
                      {scheduled ? (
                      <time dateTime={time}>
                        {new Date(time).toLocaleDateString("en-IN", { dateStyle: "medium" })},{" "}
                        <span className="whitespace-nowrap">{new Date(time).toLocaleTimeString("en-IN", { timeStyle: "short" })}</span>
                      </time>
                    ) : "As soon as possible"}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : (
              <>
                <section aria-label="Route">
                  <div className={s.stops}>
                    <Address label="Pickup" address={pickup} near={here || dropoff.point} onChange={changePickup} inputRef={startField}
                      onPin={() => { changePickup(pickup); setPin("pickup"); }} />
                    <Address label="Drop-off" address={dropoff} near={pickup.point || here} onChange={place => { setError(""); setDropoff(place); }} inputRef={endField}
                      onPin={() => setPin("drop-off")} />
                  </div>
                  <div className={s.shortcuts}>
                    <button onClick={locate} disabled={locating}>
                      {locating ? <span className={s.spin} /> : <FiCrosshair />} {locating ? "Locating…" : "Use my location"}
                    </button>
                    <button disabled={!pickup.text && !dropoff.text} onClick={() => {
                      changePickup(dropoff);
                      setDropoff(pickup);
                    }}><FiRepeat /> Swap</button>
                  </div>
                  {gpsError && <p role="status" className={s.warning}>{gpsError}</p>}
                </section>
                <section ref={vehicleOptions} tabIndex={-1} aria-label="Vehicle availability">
                  <Vehicle type={type} onChange={changeVehicle} />
                </section>
                <fieldset>
                  <legend>Pickup time</legend>
                  <div className={s.timing}>
                    <button aria-pressed={!scheduled} onClick={() => setScheduled(false)}><FiClock /> Now</button>
                    <button aria-pressed={scheduled} onClick={chooseTime}><FiCalendar /> Schedule</button>
                  </div>
                  {scheduled && <>
                    <input ref={timeField} aria-label="Pickup date and time" className={s.date}
                      type="datetime-local" aria-invalid={invalidTime} min={nextMinute()} value={time} onChange={e => setTime(e.target.value)} />
                    {invalidTime && <p className={s.warning}>Choose a future date and time.</p>}
                  </>}
                </fieldset>
              </>
            )}
          </div>
        </aside>
        <RouteMap address={dropoff.point ? dropoff.text : pickup.point && pickup.text}
          pickup={pickup.point} dropoff={dropoff.point} drivers={[...(drivers.data || []), ...drivers.offline]} type={type} route={route.data} />
      </div>
      <footer className={s.footer}>
        {problem && <p className={s.problem} role="alert">{problem} {error && review && <Link href="/user/bookings">My bookings</Link>}</p>}
        {!route.data && <span className={s.nextStep}>
          {!pickup.point ? "Choose pickup" : !dropoff.point ? "Choose drop-off" : "Route details"}
        </span>}
        {route.data && <div className={s.fare} aria-live="polite">
          <div><strong>Estimated fare</strong><p>{Number(distance)} km · {Math.max(1, Math.round(duration))} min</p></div>
          <b>{fare.data ? rupees.format(fare.data.price) : "—"}</b>
        </div>}
        <button key={review ? "review" : "book"} type="button" onClick={handle} disabled={!handle}
          aria-busy={!handle} data-sending={sending || !!created} className={s.primary}>
          {!handle && <span className={s.spin} aria-hidden="true" />}
          <span aria-live="polite">{label}</span>{handle && <FiArrowRight />}
        </button>
      </footer>
      {pin && <PinPicker label={pin} onClose={() => setPin("")}
        center={(pin === "pickup" ? pickup.point || dropoff.point : dropoff.point || pickup.point) || here}
        onSelect={place => {
          if (pin === "pickup") changePickup(place);
          else setDropoff(place);
          setPin("");
        }} />}
    </div>
  );
}
