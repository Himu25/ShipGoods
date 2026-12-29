"use client";

import React, { useState, useEffect } from "react";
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
import Cookies from "js-cookie";
import RouteStops from "../delivery/RouteStops";
import { VehicleArt, vehicles } from "../delivery/Vehicle";
import { FiChevronLeft } from "react-icons/fi";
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

const DriverCard = ({ driver, vehicle }) => {
  return (
    <section className={s.card} aria-label="Your driver">
      <div className={s.driver}>
        <span className={s.avatar} aria-hidden="true">{driver.name?.charAt(0)}</span>
        <div>
          <h2>{driver.name}</h2>
          <p>{vehicle?.model || "Your driver"}</p>
        </div>
        {vehicle?.numberPlate && <strong>{vehicle.numberPlate}</strong>}
      </div>
      {driver.licenseNumber && <div className={s.license}><span>License</span><span>{driver.licenseNumber}</span></div>}
    </section>
  );
};

const BookingPage = ({ booking }) => {
  const [currentBooking, setCurrentBooking] = useState(booking);
  const [isPaymentModalVisible, setPaymentModalVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isPaymentCompleted, setPaymentCompleted] = useState(booking.paymentId);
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
      }
    };

    socket.on("statusUpdated", handleStatusUpdate);

    return () => {
      socket.off("statusUpdated", handleStatusUpdate);
    };
  }, [booking._id, socket]);

  // Acceptance can happen between the create response and mounting this
  // screen, or during a socket reconnect. Reconcile with the saved booking.
  useEffect(() => {
    if (currentBooking.status !== "pending") return;
    const controller = new AbortController();
    async function sync() {
      try {
        const { data } = await axios.get(bookingUrl, { signal: controller.signal, timeout: 6000 });
        if (data.booking.status !== "pending") setCurrentBooking(data.booking);
        else setRequestError("");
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
  }, [currentBooking.status, bookingUrl, booking._id, socket]);

  async function cancelPickup() {
    setCancelling(true);
    try {
      const { data } = await axios.put(bookingUrl + "/cancel", {}, { timeout: 10000 });
      setCurrentBooking(data.booking);
    } catch (err) {
      setRequestError(err.response?.data?.message || "Couldn’t cancel. Please try again.");
    } finally {
      setCancelling(false);
    }
  }

  const handlePayment = async () => {
    if (!stripe || !elements) {
      return;
    }

    const cardElement = elements.getElement(CardElement);

    if (!cardElement) {
      return;
    }

    setLoading(true);

    const response = await fetch(
      `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/create-payment-intent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Cookies.get("token")}`,
        },
        // The server charges the booking's stored price.
        body: JSON.stringify({ bookingId: currentBooking._id }),
      }
    );

    const { clientSecret } = await response.json();

    const result = await stripe.confirmCardPayment(clientSecret, {
      payment_method: {
        card: cardElement,
        billing_details: {
          name: "Customer Name",
        },
      },
    });

    setLoading(false);

    if (result.error) {
    } else if (result.paymentIntent.status === "succeeded") {
      setPaymentModalVisible(false);
      setPaymentCompleted(true);
      await fetch(
        `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/booking/${currentBooking._id}/payment`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Cookies.get("token")}`,
          },
          body: JSON.stringify({ paymentId: result.paymentIntent.id }),
        }
      );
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
          extra={
            <Button onClick={() => router.push("/")} key="buy">
              Book Again
            </Button>
          }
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
  const vehicleType = currentBooking.vehicleType || currentBooking.vehicleId?.type;
  return (
    <div className={s.page}>
      <div className={result ? s.outcome : s.map}>
        {result || <DriverTracking booking={currentBooking} />}
      </div>
      <div className={s.details}>
        <section className={s.card}>
          <div className={s.header}>
            <h1 aria-live="polite">
              {awaitingStart ? "Scheduled pickup confirmed" : STATUS_LABEL[currentBooking.status] || currentBooking.status}
            </h1>
            <span title="Booking ID">#{String(currentBooking._id).slice(-8).toUpperCase()}</span>
          </div>
          <Progress status={currentBooking.status} />
          {currentBooking.status === "pending" && (
            <>
              {requestError && <p role="alert" className="mt-3 text-sm text-red-700">{requestError}</p>}
              <div className={s.actions}>
                <Link href="/user/bookings"><FiChevronLeft aria-hidden="true" /> My bookings</Link>
                <Button danger loading={cancelling} onClick={cancelPickup}>Cancel request</Button>
              </div>
            </>
          )}
        </section>

        {currentBooking.driverId && (
          <DriverCard driver={currentBooking.driverId} vehicle={currentBooking.vehicleId} />
        )}
        <section className={s.card}>
          <div className={s.header}>
            <h2>Trip details</h2>
            {vehicles[vehicleType] && (
              <div className={s.vehicle}>
                <svg aria-hidden="true" viewBox="0 0 88 46"><VehicleArt type={vehicleType} /></svg>
                {vehicles[vehicleType]}
              </div>
            )}
          </div>
          <dl className={s.stats}>
            <Stat label="Distance" value={currentBooking.distance ? Number(currentBooking.distance) + " km" : "—"} />
            <Stat label="Duration" value={currentBooking.duration ? Math.max(1, Math.round(Number(currentBooking.duration) / 60)) + " min" : "—"} />
            <Stat label="Fare" value={`₹${Number(currentBooking.price).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} accent />
          </dl>

          {currentBooking.isScheduled && (
            <p className="mb-4 text-sm text-slate-600">Scheduled for {moment(currentBooking.scheduledTime).format("D MMM YYYY, h:mm a")}</p>
          )}
          <RouteStops pickup={currentBooking.srcText} dropoff={currentBooking.destnText} />
        </section>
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
      </Modal>
    </div>
  );
};

export default BookingPage;
