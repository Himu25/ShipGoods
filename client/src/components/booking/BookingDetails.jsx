"use client";

import React, { useCallback, useState, useEffect } from "react";
import axios from "axios";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Button, Result, Modal } from "antd";
import { useRouter } from "next/navigation";
import { useSocket } from "@/context/SocketContext";
import { useStripe, useElements, CardElement } from "@stripe/react-stripe-js";
import RatingComponent from "./RateBookings";
import { ClockCircleOutlined } from "@ant-design/icons";
import moment from "moment";
import RouteStops from "../delivery/RouteStops";
import { VehicleArt, vehicles } from "../delivery/Vehicle";
import { FiChevronLeft, FiPhoneCall, FiChevronDown, FiFileText, FiClock, FiNavigation, FiPlay, FiChevronRight } from "react-icons/fi";
import Countdown from "./Countdown";
import { formatDistance, formatFare, formatMinutes } from "@/utils/format";
import s from "./Tracking.module.css";

const DriverTracking = dynamic(() => import("./DriverTracking"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-slate-500">
      Loading map…
    </div>
  ),
});

const STATUS_LABEL = {
  pending: "Finding your driver",
  expired: "Request expired",
  accepted: "Driver on the way",
  arrived: "Driver has arrived",
  collected: "Out for delivery",
  completed: "Delivered",
  cancelled: "Cancelled",
};

const stages = [
  ["pending", "Sent"], ["accepted", "Accepted"], ["arrived", "Arrived"],
  ["collected", "Picked up"], ["completed", "Delivered"],
];

const guidance = {
  pending: "No charge if nobody accepts",
  accepted: "Get your goods ready for pickup",
  arrived: "Meet your driver at pickup",
  collected: "Your goods are on the way to drop-off",
};

// The same vehicle artwork as booking, with a small streetscape behind it.
function StatusArt({ type }) {
  if (!vehicles[type]) return null;
  return (
    <svg className={s.art} viewBox="0 0 132 76" aria-hidden="true">
      <circle cx="103" cy="21" r="12" fill="#ffcd7b" />
      <path fill="#dbe9ff" d="M8 64V38h14V25h14v20h8V16h6v-5h8v5h6v16h16v-8h14v22h9V32h15v32Z" />
      <path fill="#c4dafb" d="M17 64V51h12V38h14v8h10v-5h13V30h13v18h9V36h11v15h13V40h9v24Z" />
      <path stroke="#f6fbff" strokeWidth="3" strokeDasharray="3 4" d="M49 21v16m8-16v16m11-1v13m6-13v13m41-4v15" />
      <path stroke="#99c0f5" strokeWidth="2" strokeLinecap="round" d="M2 65h126M19 72h18m55 0h10" />
      <g transform="translate(24 24)"><VehicleArt type={type} /></g>
    </svg>
  );
}

function Timeline({ status }) {
  const current = stages.findIndex(([key]) => key === status);
  if (current < 0) return null;
  return (
    <ol className={s.timeline} aria-label="Delivery stages">
      {stages.map(([key, label], index) => (
        <li key={key} aria-current={index === current ? "step" : undefined} data-done={index <= current}>
          <span aria-hidden="true" />{label}
        </li>
      ))}
    </ol>
  );
}

function revealTrip(event) {
  const details = event.currentTarget;
  if (details.open) {
    details.scrollIntoView({
      block: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }
}

const CODE_LABELS = { cancel: "Cancellation code", pickup: "Location code" };

// A code appears only after the support agent asks for it, one per purpose.
function Support({ phone, codes = [] }) {
  return (
    <div className={s.support} role="group" aria-label="Booking support">
      <a href={"tel:" + phone}><FiPhoneCall aria-hidden="true" /> Call support</a>
      <div className={s.codes} aria-live="polite">
        {codes.map(({ purpose, code, detail }) => (
          <div key={purpose} data-purpose={purpose}>
            <span>{CODE_LABELS[purpose]}</span>
            <strong aria-label={code.split("").join(" ")}>
              {code.split("").map((digit, index) => <span key={index}>{digit}</span>)}
            </strong>
            {detail && <small>{detail}</small>}
          </div>
        ))}
      </div>
    </div>
  );
}

function Driver({ driver, vehicle, type }) {
  const names = driver.name?.trim().split(/\s+/) || [];
  const initials = (names[0]?.charAt(0) || "") + (names.length > 1 ? names.at(-1).charAt(0) : "");
  return (
    <div className={s.driver}>
      <span className={s.avatar} aria-hidden="true">{initials.toUpperCase() || "D"}</span>
      <div>
        <h2>{driver.name || "Your driver"}</h2>
        <p>{vehicle?.model || vehicles[type] || "Your driver"}</p>
      </div>
      {vehicle?.numberPlate && <strong aria-label={"Number plate " + vehicle.numberPlate}>{vehicle.numberPlate}</strong>}
    </div>
  );
}

const BookingPage = ({ booking }) => {
  const [currentBooking, setCurrentBooking] = useState(booking);
  const [isPaymentModalVisible, setPaymentModalVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isPaymentCompleted, setPaymentCompleted] = useState(Boolean(booking.paidAt));
  const [paymentError, setPaymentError] = useState("");
  const [clockOffset, setClockOffset] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [demoPrompt, setDemoPrompt] = useState(null);
  const endPrompt = demoPrompt === "end";
  const [startingDemo, setStartingDemo] = useState(false);
  const bookingUrl = process.env.NEXT_PUBLIC_API_BASE_URL + "/api/booking/" + booking._id;
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const socket = useSocket();

  const awaitingStart = currentBooking.isScheduled && !currentBooking.startedAt && currentBooking.status === "accepted";
  const expired = currentBooking.status === "expired";
  const isCancelled = currentBooking.status === "cancelled";
  const isDemo = Boolean(currentBooking.demo);
  const demoFinished = isDemo && isCancelled;
  const canDemo = currentBooking.status === "pending" && !currentBooking.isScheduled;
  const fee = currentBooking.cancellationFee || 0;
  const cancellable = ["pending", "accepted", "arrived"].includes(currentBooking.status);
  const waitMs = Date.parse(currentBooking.waitEndsAt) - Date.now() - clockOffset;

  const show = useCallback((latest) => {
    setClockOffset(Date.parse(latest.serverTime) - Date.now());
    setCurrentBooking(latest);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const { data } = await axios.get(bookingUrl, { timeout: 8000 });
      show(data.booking);
      setRequestError("");
    } catch {
      setRequestError("Couldn’t refresh the booking. Please reload the page.");
    }
  }, [bookingUrl, show]);
  // The page itself may come from the router cache, so load it fresh once.
  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!socket) return;

    socket.emit("registerUser", booking.userId);

    const handleStatusUpdate = (data) => {
      if (data.bookingId === booking._id) {
        setCurrentBooking((prevBooking) => ({
          ...prevBooking,
          status: data.newStatus,
          startedAt: data.startedAt || prevBooking.startedAt,
        }));
        refresh(); // timers, fee and the support line depend on the full booking
      }
    };
    const handlePickupChange = (data) => {
      if (data.bookingId !== booking._id) return;
      refresh();
    };

    const handleCode = ({ bookingId, purpose, code, detail }) => {
      if (bookingId !== booking._id) return;
      setCurrentBooking((previous) => previous.support ? {
        ...previous,
        support: {
          ...previous.support,
          codes: [...(previous.support.codes || []).filter((c) => c.purpose !== purpose), ...(code ? [{ purpose, code, detail }] : [])],
        },
      } : previous);
    };
    // The phone suspends this page during a call; catch up when it is back.
    const handleVisible = () => { if (document.visibilityState === "visible") refresh(); };

    // Catch up on arrival, pickup changes or a demo ending while offline.
    socket.on("connect", refresh);
    socket.on("statusUpdated", handleStatusUpdate);
    socket.on("pickupChanged", handlePickupChange);
    socket.on("supportCode", handleCode);
    document.addEventListener("visibilitychange", handleVisible);

    return () => {
      socket.off("connect", refresh);
      socket.off("statusUpdated", handleStatusUpdate);
      socket.off("pickupChanged", handlePickupChange);
      socket.off("supportCode", handleCode);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [booking._id, booking.userId, refresh, socket]);

  // Acceptance can happen between the create response and mounting this
  // screen, or during a socket reconnect. Reconcile with the saved booking.
  useEffect(() => {
    if (currentBooking.status !== "pending") return;
    const controller = new AbortController();
    async function sync() {
      try {
        const { data } = await axios.get(bookingUrl, { signal: controller.signal, timeout: 6000 });
        show(data.booking);
        setRequestError("");
      } catch {
        if (!controller.signal.aborted) setRequestError("Couldn’t refresh the booking. Retrying…");
      }
    }
    const accepted = ({ bookingId }) => { if (bookingId === booking._id) sync(); };
    socket?.on("bookingAccepted", accepted);
    sync();
    const interval = setInterval(sync, 8000);
    return () => {
      controller.abort();
      clearInterval(interval);
      socket?.off("bookingAccepted", accepted);
    };
  }, [currentBooking.status, bookingUrl, booking._id, show, socket]);

  async function cancelPickup() {
    setCancelling(true);
    setRequestError("");
    try {
      const { data: quote } = await axios.get(bookingUrl + "/cancel-quote", { timeout: 10000 });
      if (!quote.allowed) {
        await refresh();
        setRequestError(quote.message);
        return;
      }
      if (!isDemo && currentBooking.status !== "pending" && !(await confirmCancel(quote.fee))) return;
      const { data } = await axios.put(bookingUrl + "/cancel", { acceptedFee: quote.fee }, { timeout: 10000 });
      setCurrentBooking((previous) => ({ ...previous, ...data.booking, driverId: previous.driverId, vehicleId: previous.vehicleId }));
    } catch (err) {
      setRequestError(err.response?.data?.message || "Couldn’t cancel. Please try again.");
    } finally {
      setDemoPrompt(null);
      setCancelling(false);
    }
  }

  async function startDemo() {
    if (startingDemo || cancelling || !canDemo) return;
    setStartingDemo(true);
    setRequestError("");
    try {
      await axios.post(bookingUrl + "/demo-driver", {}, { timeout: 20000 });
      await refresh();
    } catch (err) {
      await refresh(); // a real driver may have accepted meanwhile
      setRequestError(err.response?.data?.message || "Couldn’t start the demo. Please try again.");
    } finally {
      setDemoPrompt(null);
      setStartingDemo(false);
    }
  }

  const confirmCancel = (fee) => new Promise((resolve) => {
    Modal.confirm({
      centered: true,
      autoFocusButton: "cancel",
      title: "Cancel this booking?",
      content: fee
        ? `The driver has arrived and waited, so a ₹${fee} cancellation fee applies.`
        : "Your driver has already accepted. Cancelling now is free.",
      okText: fee ? `Cancel and pay ₹${fee}` : "Cancel booking",
      okButtonProps: { danger: true, style: { minHeight: 44 } },
      cancelButtonProps: { style: { minHeight: 44 } },
      cancelText: "Keep booking",
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });

  const paid = () => {
    setPaymentModalVisible(false);
    setPaymentCompleted(true);
  };

  const handlePayment = async () => {
    const cardElement = elements?.getElement(CardElement);
    if (!stripe || !cardElement) return;
    const apiUrl = process.env.NEXT_PUBLIC_API_BASE_URL + "/api";
    setLoading(true);
    setPaymentError("");
    try {
      // The server decides the amount, and says so if it was already paid.
      const { data } = await axios.post(apiUrl + "/create-payment-intent", { bookingId: currentBooking._id }, { timeout: 15000 });
      if (data.alreadyPaid) return paid();
      const result = await stripe.confirmCardPayment(data.clientSecret, { payment_method: { card: cardElement } });
      if (result.error) return setPaymentError(result.error.message);
      await axios.put(`${apiUrl}/booking/${currentBooking._id}/payment`, { paymentId: result.paymentIntent.id }, { timeout: 15000 });
      paid();
    } catch (err) {
      // Safe to press again: the server recognises a payment that went through.
      setPaymentError(err.response?.data?.message || "Couldn’t confirm the payment. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const renderResult = () => {
    if (awaitingStart) {
      return (
        <Result
          className={s.result}
          status="info"
          title="Scheduled pickup confirmed"
          subTitle={`Scheduled to start on ${moment(
            currentBooking.scheduledTime
          ).format("MMMM Do YYYY, h:mm a")}`}
          icon={
            <ClockCircleOutlined
              style={{ color: "var(--sg-blue)", fontSize: "48px" }}
            />
          }
          extra={
            <Button onClick={() => router.push("/")} key="buy">
              Go to home
            </Button>
          }
        />
      );
    }

    if (demoFinished) {
      return (
        <section className={s.demoEnd}>
          <StatusArt type={currentBooking.vehicleType} />
          <h1>Demo ended</h1>
          <p>No goods were picked up and you weren’t charged.</p>
          <Link href="/">Book a delivery <FiChevronRight aria-hidden="true" /></Link>
        </section>
      );
    }

    if (expired || isCancelled) {
      return (
        <Result
          className={s.result}
          status="info"
          title={expired ? "No driver accepted in time" : "Booking cancelled"}
          subTitle={expired ? "Nothing was charged. Please try again."
            : fee > 0 ? `${currentBooking.noShow ? "The driver waited but no one came to the pickup. " : ""}Cancellation fee: ₹${fee}` : undefined}
          extra={[
            fee > 0 && (
              <Button type="primary" key="pay" disabled={isPaymentCompleted} onClick={() => setPaymentModalVisible(true)}>
                {isPaymentCompleted ? "Fee paid" : `Pay ₹${fee} fee`}
              </Button>
            ),
            <Button onClick={() => router.push("/")} key="buy">
              Book again
            </Button>,
          ]}
        />
      );
    }

    if (currentBooking.status === "completed") {
      return (
        <Result
          status="success"
          className={s.result}
          title="Your goods are at the drop-off"
          subTitle={isPaymentCompleted ? "Payment received" : undefined}
          extra={[
            <Button
              type="primary"
              onClick={() => setPaymentModalVisible(true)}
              key="pay"
              disabled={isPaymentCompleted}
            >
              {isPaymentCompleted ? "Paid" : `Pay ${formatFare(currentBooking.price)}`}
            </Button>,
            <Button onClick={() => router.push("/")} key="buy">
              Book again
            </Button>,
            <RatingComponent
              key="rating"
              bookingId={booking._id}
              initialRating={booking?.rating}
            />,
          ]}
        />
      );
    }

    return null;
  };

  const result = renderResult();
  const support = !awaitingStart && ["accepted", "arrived"].includes(currentBooking.status) && currentBooking.support;
  const driver = demoFinished ? null : currentBooking.driverId;
  const vehicle = currentBooking.vehicleId;
  const vehicleType = currentBooking.vehicleType || vehicle?.type;
  const { status, price, distance, duration, offerExpiresAt, waitEndsAt } = currentBooking;
  const waiting = status === "arrived" && waitMs > 0;
  const title = awaitingStart ? "Scheduled pickup" : STATUS_LABEL[status] || status;
  const hint = isDemo && status === "arrived" ? "Waiting at the pickup point"
    : isDemo && status === "accepted" ? "Heading to your pickup point" : guidance[status];
  const fare = formatFare(price);
  return (
    <div className={s.page}>
      <div className={result ? s.outcome : s.map} data-tracking={!!driver} data-waiting={waiting}>
        {result || <DriverTracking booking={currentBooking} />}
      </div>
      <div className={s.details}>
        <Link href="/user/bookings" className={s.back} data-overlay={!result}>
          <FiChevronLeft aria-hidden="true" /> My bookings
        </Link>
        {!demoFinished && (
          <section className={s.status} aria-label="Delivery status">
            <div className={s.headline} aria-live="polite">
              <div>
                {isDemo && <span className={s.demoTag}><FiPlay aria-hidden="true" /> Demo</span>}
                <h1>{title}</h1>
                {!result && <p>{hint}</p>}
              </div>
              {!result && <StatusArt type={vehicleType} />}
            </div>
            {!awaitingStart && <Timeline status={status} />}
            {status === "pending" && (
              <Countdown compact endsAt={offerExpiresAt} clockOffset={clockOffset} onEnd={refresh} label="Time left to find a driver">
                Driver response time left
              </Countdown>
            )}
            {waiting && (
              <Countdown compact endsAt={waitEndsAt} clockOffset={clockOffset} onEnd={refresh} label={isDemo ? "Pickup wait remaining" : "Free waiting time left"}>
                {isDemo ? "Pickup wait remaining" : "Free cancellation ends in"}
              </Countdown>
            )}
            {!isDemo && status === "arrived" && !waiting && waitEndsAt && (
              <p className={s.notice}>Free waiting time has ended. A cancellation fee may apply.</p>
            )}
          </section>
        )}

        {canDemo && (
          <button type="button" className={s.demo} aria-haspopup="dialog" disabled={startingDemo || cancelling}
            onClick={() => setDemoPrompt("start")}>
            <span className={s.play}><FiPlay aria-hidden="true" /></span>
            <span>
              <strong>Try a demo driver</strong>
              <span>Preview pickup tracking for free</span>
            </span>
            <FiChevronRight aria-hidden="true" />
          </button>
        )}
        <Modal
          className={s.demoModal} centered width={408} footer={null}
          open={(demoPrompt === "start" && canDemo) || (endPrompt && isDemo && cancellable)}
          title={<>
            <StatusArt type={vehicleType} />
            <span>{endPrompt ? "End this demo?" : "Try a demo driver?"}</span>
          </>}
          onCancel={() => setDemoPrompt(null)}
          closable={!startingDemo && !cancelling} maskClosable={!startingDemo && !cancelling}
          keyboard={!startingDemo && !cancelling}
        >
          <div className={s.demoPrompt}>
            {endPrompt ? (
              <p>Live tracking will stop. You won’t be charged.</p>
            ) : (
              <p>Starting a demo stops your real driver search. You’ll see a simulated {vehicles[vehicleType]?.toLowerCase() || "vehicle"} approach your pickup. No goods will be collected or payment taken.</p>
            )}
            <Button type="primary" block loading={startingDemo || cancelling} danger={endPrompt}
              onClick={endPrompt ? cancelPickup : startDemo}>
              {endPrompt ? "End demo" : startingDemo ? "Starting demo…" : "Start demo"}
            </Button>
            <Button block disabled={startingDemo || cancelling}
              onClick={() => setDemoPrompt(null)}>
              {endPrompt ? "Keep watching" : "Keep searching"}
            </Button>
          </div>
        </Modal>
        {requestError && <p role="alert" className={s.error}>{requestError}</p>}

        {(driver || support?.phone) && (
          <section className={s.contact} aria-label="Driver and support">
            {driver && <Driver driver={driver} vehicle={vehicle} type={vehicleType} />}
            {support?.phone && <Support {...support} />}
          </section>
        )}

        <details className={s.trip} onToggle={revealTrip}>
          <summary>
            <FiFileText aria-hidden="true" />
            Trip details
            <span className={s.fare}>{fare}</span>
            <FiChevronDown aria-hidden="true" />
          </summary>
          <div className={s.tripBody}>
            <div className={s.stats}>
              {vehicles[vehicleType] && (
                <span>
                  <svg className={s.vehicle} aria-hidden="true" viewBox="0 0 88 46"><VehicleArt type={vehicleType} /></svg>
                  {vehicles[vehicleType]}
                </span>
              )}
              {Number(distance) > 0 && <span><FiNavigation aria-hidden="true" />{formatDistance(distance)}</span>}
              {Number(duration) > 0 && <span><FiClock aria-hidden="true" />{formatMinutes(Number(duration) / 60)}</span>}
            </div>
            {currentBooking.isScheduled && (
              <p className="mb-4 text-sm text-slate-600">Scheduled for {moment(currentBooking.scheduledTime).format("D MMM YYYY, h:mm a")}</p>
            )}
            <RouteStops pickup={currentBooking.srcText} dropoff={currentBooking.destnText} />
            <dl className={s.reference}>
              <div><dt>Booking ID</dt><dd>#{String(currentBooking._id).slice(-8).toUpperCase()}</dd></div>
              {driver?.licenseNumber && <div><dt>Driver license</dt><dd>{driver.licenseNumber}</dd></div>}
            </dl>
            {support?.phone && (
              <p className={s.instructions}>
                Call from your registered number for help with this trip.
                {status === "accepted" && !currentBooking.originalPickup?.length && " You can move the pickup once, up to 2 km."}
                {" If you ask to cancel or move the pickup, a code appears here to read out."}
              </p>
            )}
          </div>
        </details>
        {cancellable && (
          <div className={s.actions}>
            <Button type="text" danger loading={cancelling} disabled={startingDemo} onClick={isDemo ? () => setDemoPrompt("end") : cancelPickup}>
              {isDemo ? "End demo" : status === "pending" ? "Cancel request" : "Cancel booking"}
            </Button>
          </div>
        )}
      </div>

      <Modal
        title="Pay by card"
        open={isPaymentModalVisible}
        onCancel={() => setPaymentModalVisible(false)}
        footer={[
          <Button key="cancel" onClick={() => setPaymentModalVisible(false)}>
            Cancel
          </Button>,
          <Button
            key="pay"
            type="primary"
            onClick={handlePayment}
            loading={loading}
            disabled={loading || isPaymentCompleted}
          >
            Pay now
          </Button>,
        ]}
      >
        <p className="mb-4">Enter your card details</p>
        <div className="flex flex-row space-x-4">
          <div className="w-full p-2 border rounded-md">
            <CardElement />
          </div>
        </div>
        {paymentError && <p role="alert" className="mt-3 text-sm text-red-700">{paymentError}</p>}
      </Modal>
    </div>
  );
};

export default BookingPage;
