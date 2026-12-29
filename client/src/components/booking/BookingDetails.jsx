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
import toast from "react-hot-toast";
import RouteStops from "../delivery/RouteStops";
import { VehicleArt, vehicles } from "../delivery/Vehicle";
import { FiChevronLeft, FiPhoneCall, FiHelpCircle, FiChevronDown } from "react-icons/fi";
import Countdown from "./Countdown";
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
  collected: "Goods in transit",
  completed: "Delivered",
  cancelled: "Cancelled",
};

const stages = [
  ["pending", "Sent"], ["accepted", "Accepted"], ["arrived", "Arrived"],
  ["collected", "Picked up"], ["completed", "Delivered"],
];

function Progress({ status }) {
  const current = stages.findIndex(([key]) => key === status);
  if (current < 0) return null;
  return (
    <ol className={s.progress} aria-label="Delivery progress">
      {stages.map(([key, label], index) => (
        <li key={key} aria-current={index === current ? "step" : undefined} data-done={index <= current}>
          <span aria-hidden="true" />{label}
        </li>
      ))}
    </ol>
  );
}

const Stat = ({ label, value, accent }) => (
  <div>
    <dt>{label}</dt>
    <dd className={accent ? "text-blue-700" : "text-slate-900"}>{value}</dd>
  </div>
);

function Support({ phone, code }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={s.help} onClick={() => setOpen(true)}>
        <FiHelpCircle aria-hidden="true" /> Trip help
      </button>
      <Modal title="Trip help" open={open} onCancel={() => setOpen(false)} footer={null} width={400}>
        <div className={s.support}>
          <p>Call from your registered number to locate your driver, cancel, or move the pickup up to 2 km.</p>
          {code && <div>Support code <strong>{code}</strong></div>}
          <a href={"tel:" + phone}><FiPhoneCall aria-hidden="true" /> Call support</a>
        </div>
      </Modal>
    </>
  );
}

function Driver({ driver, vehicle }) {
  return (
    <div className={s.driver}>
      <span className={s.avatar} aria-hidden="true">{driver.name?.charAt(0)}</span>
      <div>
        <h2>{driver.name || "Your driver"}</h2>
        {vehicle?.model && <p>{vehicle.model}</p>}
      </div>
      {vehicle?.numberPlate && <strong>{vehicle.numberPlate}</strong>}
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
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 901px)");
    const sync = () => setWide(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const [cancelling, setCancelling] = useState(false);
  const [requestError, setRequestError] = useState("");
  const bookingUrl = process.env.NEXT_PUBLIC_API_BASE_URL + "/api/booking/" + booking._id;
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const socket = useSocket();

  const awaitingStart = currentBooking.isScheduled && !currentBooking.startedAt && currentBooking.status === "accepted";
  const expired = currentBooking.status === "expired";
  const isCancelled = currentBooking.status === "cancelled";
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
      toast.success("Pickup changed to " + data.srcText);
    };

    socket.on("statusUpdated", handleStatusUpdate);
    socket.on("pickupChanged", handlePickupChange);

    return () => {
      socket.off("statusUpdated", handleStatusUpdate);
      socket.off("pickupChanged", handlePickupChange);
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
      if (currentBooking.status !== "pending" && !(await confirmCancel(quote.fee))) return;
      const { data } = await axios.put(bookingUrl + "/cancel", { acceptedFee: quote.fee }, { timeout: 10000 });
      setCurrentBooking((previous) => ({ ...previous, ...data.booking, driverId: previous.driverId, vehicleId: previous.vehicleId }));
    } catch (err) {
      setRequestError(err.response?.data?.message || "Couldn’t cancel. Please try again.");
    } finally {
      setCancelling(false);
    }
  }

  const confirmCancel = (fee) => new Promise((resolve) => {
    Modal.confirm({
      title: "Cancel this booking?",
      content: fee
        ? `The driver has arrived and waited, so a ₹${fee} cancellation fee applies.`
        : "Your driver has already accepted. Cancelling now is free.",
      okText: fee ? `Cancel and pay ₹${fee}` : "Cancel booking",
      okButtonProps: { danger: true },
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
              style={{ color: "#1890ff", fontSize: "50px" }}
            />
          }
          extra={
            <Button onClick={() => router.push("/")} key="buy">
              Go to Home
            </Button>
          }
        />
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
              Book Again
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
          title="Your goods have been delivered successfully!"
          subTitle="Thank you for using our service. We hope to serve you again!"
          extra={[
            <Button
              type="primary"
              onClick={() => setPaymentModalVisible(true)}
              key="pay"
              disabled={isPaymentCompleted}
            >
              {isPaymentCompleted ? "Payment Completed" : "Complete Payment"}
            </Button>,
            <Button onClick={() => router.push("/")} key="buy">
              Book Again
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
  const driver = currentBooking.driverId;
  const vehicle = currentBooking.vehicleId;
  const vehicleType = currentBooking.vehicleType || vehicle?.type;
  const fare = Number(currentBooking.price).toLocaleString("en-IN", { style: "currency", currency: "INR" });
  return (
    <div className={s.page}>
      <div className={result ? s.outcome : s.map} data-tracking={!!driver}>
        {result || <DriverTracking booking={currentBooking} />}
      </div>
      <div className={s.details}>
        <Link href="/user/bookings" className={s.back} data-overlay={!result}>
          <FiChevronLeft aria-hidden="true" /> My bookings
        </Link>
        <section className={s.card}>
          <div className={s.header}>
            <h1 aria-live="polite">
              {awaitingStart ? "Scheduled pickup confirmed" : STATUS_LABEL[currentBooking.status] || currentBooking.status}
            </h1>
            <span title="Booking ID">#{String(currentBooking._id).slice(-8).toUpperCase()}</span>
          </div>
          <Progress status={currentBooking.status} />
          {currentBooking.status === "pending" && (
            <Countdown endsAt={currentBooking.offerExpiresAt} clockOffset={clockOffset} onEnd={refresh} label="Time left to find a driver">
              <strong>Waiting for acceptance</strong>
              <p>No charge if your request expires.</p>
            </Countdown>
          )}
          {currentBooking.status === "arrived" && waitMs > 0 && (
            <Countdown endsAt={currentBooking.waitEndsAt} clockOffset={clockOffset} onEnd={refresh} label="Driver waiting time left">
              <strong>Your driver is waiting</strong>
              <p>Please meet them at the pickup. After this time a fee applies if the booking is cancelled.</p>
            </Countdown>
          )}
          {driver && <Driver driver={driver} vehicle={vehicle} />}
          {requestError && <p role="alert" className="mt-3 text-sm text-red-700">{requestError}</p>}
          {cancellable && (
            <div className={s.actions}>
              {support?.phone && <Support {...support} />}
              <Button type="text" danger loading={cancelling} onClick={cancelPickup}>
                {currentBooking.status === "pending" ? "Cancel request" : "Cancel booking"}
              </Button>
            </div>
          )}
        </section>

        <details className={s.trip} open={wide || !driver || !!result}>
          <summary>
            <span>Trip details</span>
            {vehicles[vehicleType] && (
              <span className={s.vehicle}>
                <svg aria-hidden="true" viewBox="0 0 88 46"><VehicleArt type={vehicleType} /></svg>
                <span>{vehicles[vehicleType]}</span>
              </span>
            )}
            <span className={s.fare}>{fare}</span>
            <FiChevronDown aria-hidden="true" />
          </summary>
          <dl className={s.stats}>
            <Stat label="Distance" value={currentBooking.distance ? Number(currentBooking.distance) + " km" : "—"} />
            <Stat label="Duration" value={currentBooking.duration ? Math.max(1, Math.round(Number(currentBooking.duration) / 60)) + " min" : "—"} />
            <Stat label="Fare" value={fare} accent />
          </dl>

          {currentBooking.isScheduled && (
            <p className="mb-4 text-sm text-slate-600">Scheduled for {moment(currentBooking.scheduledTime).format("D MMM YYYY, h:mm a")}</p>
          )}
          <RouteStops pickup={currentBooking.srcText} dropoff={currentBooking.destnText} />
          {driver?.licenseNumber && <div className={s.license}>Driver license <span>{driver.licenseNumber}</span></div>}
        </details>
      </div>

      <Modal
        title="Complete Payment"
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
            Pay Now
          </Button>,
        ]}
      >
        <p className="mb-4">Please enter your payment details below:</p>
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
