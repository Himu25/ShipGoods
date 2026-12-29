"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import axios from "axios";
import { toast } from "react-hot-toast";
import { useRouter } from "next/navigation";

const SOCKET_URL =
  process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:3000";
const OFFER_SEC = 30;


function formatDuration(durationInSeconds = 0) {
  const minutes = Math.max(1, Math.round(Number(durationInSeconds) / 60));
  return `${minutes} min`;
}

function formatPrice(price = 0) {
  return `₹${Number(price).toFixed(0)}`;
}

function TripOfferCard({
  booking,
  secondsLeft,
  onAccept,
  onReject,
  accepting,
}) {
  const progress = Math.max(0, (secondsLeft / OFFER_SEC) * 100);

  return (
    <div className="sg-offer" role="dialog" aria-label="New trip offer">
      <div className="sg-offer__scrim" />
      <div className="sg-offer__sheet">
        <div
          className="sg-offer__progress"
          style={{ width: `${progress}%` }}
          aria-hidden
        />

        <div className="sg-offer__top">
          <button
            type="button"
            className="sg-offer__dismiss"
            onClick={onReject}
            disabled={accepting}
            aria-label="Decline trip"
          >
            ✕
          </button>
          <div className="sg-offer__brand">
            <span className="sg-offer__brand-mark">SG</span>
            <div>
              <p className="sg-offer__brand-title">ShipGoods</p>
              <p className="sg-offer__brand-sub">{booking.isScheduled ? "Scheduled pickup" : "New trip offer"} · {secondsLeft}s</p>
            </div>
          </div>
        </div>

        <div className="sg-offer__fare">
          <span className="sg-offer__fare-amount">
            {formatPrice(booking?.price)}
          </span>
          <span className="sg-offer__fare-meta">
            {Number(booking?.distance || 0).toFixed(1)} km ·{" "}
            {formatDuration(booking?.duration)}
          </span>
        </div>

        {booking.isScheduled && (
          <p className="sg-offer__rider">
            Pickup on {new Date(booking.scheduledTime).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
          </p>
        )}

        <div className="sg-offer__route">
          <div className="sg-offer__leg">
            <span className="sg-offer__dot sg-offer__dot--a" />
            <div>
              <p className="sg-offer__leg-label">Pickup</p>
              <p className="sg-offer__leg-text">
                {booking?.srcText || "Pickup location"}
              </p>
            </div>
          </div>
          <div className="sg-offer__rail" aria-hidden />
          <div className="sg-offer__leg">
            <span className="sg-offer__dot sg-offer__dot--b" />
            <div>
              <p className="sg-offer__leg-label">Drop-off</p>
              <p className="sg-offer__leg-text">
                {booking?.destnText || "Drop location"}
              </p>
            </div>
          </div>
        </div>

        {booking?.userName && (
          <p className="sg-offer__rider">
            Rider <strong>{booking.userName}</strong>
          </p>
        )}

        <button
          type="button"
          className="sg-offer__accept"
          onClick={onAccept}
          disabled={accepting}
        >
          {accepting ? "Accepting…" : "Accept trip"}
        </button>
      </div>
    </div>
  );
}

const DriverDashboard = ({ driverId, token }) => {
  const [activeTrip, setActiveTrip] = useState("");
  const [online, setOnline] = useState(false);
  const [incoming, setIncoming] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(OFFER_SEC);
  const [accepting, setAccepting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [issue, setIssue] = useState("");
  const socketRef = useRef(null);
  const acceptLock = useRef(false);

  // Offers this driver declined; the pending poll and socket pushes would
  // otherwise re-offer the same booking every few seconds.
  const declinedIds = useRef(new Set());
  const router = useRouter();

  // A driver who leaves the map must be able to return to an active job.
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    axios.get(`${process.env.NEXT_PUBLIC_API_BASE_URL}/api/auth/me`, {
      headers: { Authorization: "Bearer " + token }, signal: controller.signal, timeout: 6000,
    }).then(({ data }) => {
      const trip = data.driverInfo?.activeBookingId;
      if (trip) {
        setActiveTrip(trip);
        setSharing(false);
      }
    }).catch(() => { /* Going online also checks current availability. */ });
    return () => controller.abort();
  }, [token]);
  useEffect(() => {
    if (!sharing || !token) return;
    const socket = io(SOCKET_URL, { transports: ["websocket"], auth: { token } });
    socketRef.current = socket;
    let active = true;
    let locating = false;

    function stop(message) {
      if (!active) return;
      setIssue(message);
      setSharing(false);
      setOnline(false);
      setIncoming(null);
    }

    function publish() {
      if (!active || !socket.connected || locating) return;
      locating = true;
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        locating = false;
        if (!active || !socket.connected) return;
        const { latitude, longitude } = coords;
        socket.timeout(6000).emit("driverReady", { latitude, longitude }, (err, ready) => {
          if (!active || !socket.connected) return;
          if (err) return stop("Connection timed out. Please try again.");
          if (!ready) return stop("Check your vehicle assignment and finish any active trip first.");
          setOnline(true);
        });
      }, () => stop("Allow location access and try again."), {
        enableHighAccuracy: true, maximumAge: 10000, timeout: 10000,
      });
    }

    socket.on("connect", publish);
    socket.on("disconnect", () => { setOnline(false); setIncoming(null); });
    socket.on("connect_error", () => stop("Unable to connect. Please try again."));
    socket.on("pickupRequested", booking => {
      if (!booking?._id || declinedIds.current.has(booking._id) || acceptLock.current) return;
      setIncoming(current => current || booking);
    });
    const heartbeat = setInterval(publish, 15000);
    return () => {
      active = false;
      clearInterval(heartbeat);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [sharing, token]);

  // Poll pending bookings so offers still show if socket delivery misses
  useEffect(() => {
    if (!online || incoming) return;
    const controller = new AbortController();

    const pull = async () => {
      try {
        const res = await axios.get(
          `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/booking/pending`,
          { signal: controller.signal, timeout: 2800 }
        );
        const next = res.data?.bookings?.find(
          (b) => !declinedIds.current.has(String(b._id))
        );
        if (next?._id && !controller.signal.aborted) {
          setIncoming(next);
          acceptLock.current = false;
          setAccepting(false);
        }
      } catch (err) {
        if (!controller.signal.aborted) console.warn("Pending poll failed", err.message);
      }
    };

    pull();
    const id = setInterval(pull, 3000);
    return () => { controller.abort(); clearInterval(id); };
  }, [online, incoming]);

  const acceptBooking = useCallback(
    async (bookingDetails) => {
      if (!bookingDetails || acceptLock.current) return;
      acceptLock.current = true;
      setAccepting(true);

      try {
        await axios.post(
          `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/booking/accept`,
          { bookingId: bookingDetails._id },
          { timeout: 15000 }
        );

        toast.success("Trip accepted");
        setIncoming(null);
        setAccepting(false);
        acceptLock.current = false;

        setOnline(false);
        setSharing(false);
        router.push(bookingDetails.isScheduled
          ? "/driver/scheduled-bookings"
          : "/driver/map/" + bookingDetails._id);
      } catch (error) {
        console.error("Accept failed:", error);
        toast.error(
          error.response?.data?.message || "Failed to accept trip."
        );
        acceptLock.current = false;
        setAccepting(false);
        setIncoming(null);
      }
    },
    [router]
  );

  const rejectBooking = useCallback(
    (bookingDetails) => {
      if (bookingDetails?._id) declinedIds.current.add(String(bookingDetails._id));
      socketRef.current?.emit("rejectBooking", {
        driverId,
        bookingId: bookingDetails?._id,
        userId:
          bookingDetails?.userId?._id ||
          bookingDetails?.userId ||
          bookingDetails?.user?._id,
      });
      setIncoming(null);
      setSecondsLeft(OFFER_SEC);
      acceptLock.current = false;
      toast("Trip declined");
    },
    [driverId]
  );

  useEffect(() => {
    if (!incoming) {
      setSecondsLeft(OFFER_SEC);
      return;
    }
    setSecondsLeft(OFFER_SEC);
  }, [incoming]);

  useEffect(() => {
    if (!incoming || accepting) return;
    if (secondsLeft <= 0) {
      // An unanswered offer is declined, never accepted on the driver's behalf.
      rejectBooking(incoming);
      return;
    }
    const t = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [incoming, secondsLeft, accepting, rejectBooking]);

  function toggleSharing() {
    if (!navigator.geolocation) return setIssue("This device cannot provide a location.");
    if (!token) return setIssue("Please log in again.");
    setIssue("");
    setOnline(false);
    setIncoming(null);
    setSharing(!sharing);
  }

  return (
    <div className="sg-driver-home">
      <div className="sg-driver-home__gate">
        <div className="sg-driver-home__card">
          <p className="sg-driver-home__eyebrow">ShipGoods Driver</p>
          {activeTrip ? <>
            <h1>Trip in progress</h1>
            <button type="button" className="sg-driver-home__go" onClick={() => router.push("/driver/map/" + activeTrip)}>
              Resume trip
            </button>
          </> : <>
          <h1 role="status">{online ? "You’re online" : sharing ? "Connecting…" : "Ready for trips?"}</h1>
          <p>{online ? "Sharing your location and listening for nearby pickups."
            : "Go online to share your location and receive nearby trip offers."}</p>
          {issue && <p role="alert" className="text-red-700">{issue}</p>}
          <button type="button" className="sg-driver-home__go" onClick={toggleSharing}>
            {sharing ? "Go offline" : "Go online"}
          </button>
          </>}
        </div>
      </div>

      {incoming && (
        <TripOfferCard
          booking={incoming}
          secondsLeft={secondsLeft}
          accepting={accepting}
          onAccept={() => acceptBooking(incoming)}
          onReject={() => rejectBooking(incoming)}
        />
      )}
    </div>
  );
};

export default DriverDashboard;
