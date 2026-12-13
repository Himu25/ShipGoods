"use client";

import React, { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { Steps, Button, Result, Modal, Tag } from "antd";
import { useRouter } from "next/navigation";
import { useSocket } from "@/context/SocketContext";
import { useStripe, useElements, CardElement } from "@stripe/react-stripe-js";
import RatingComponent from "./RateBookings";
import { ClockCircleOutlined, ThunderboltFilled } from "@ant-design/icons";
import moment from "moment";
import Cookies from "js-cookie";

const DriverTracking = dynamic(() => import("./DriverTracking"), {
  ssr: false,
  loading: () => (
    <div className="flex h-64 items-center justify-center text-slate-500">
      Loading map…
    </div>
  ),
});

const STATUS_LABEL = {
  pending: "Finding your driver",
  accepted: "Driver on the way",
  arrived: "Driver has arrived",
  collected: "Goods in transit",
  completed: "Delivered",
  cancelled: "Cancelled",
};

const STATUS_COLOR = {
  pending: "gold",
  accepted: "blue",
  arrived: "cyan",
  collected: "purple",
  completed: "green",
  cancelled: "red",
};

const Stat = ({ label, value, accent }) => (
  <div className="rounded-xl bg-slate-50 px-3 py-2">
    <p className="m-0 text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</p>
    <p className={`m-0 mt-0.5 text-sm font-bold ${accent ? "text-blue-600" : "text-slate-900"}`}>
      {value}
    </p>
  </div>
);

const Place = ({ dot, label, text }) => (
  <div className="relative pb-3 last:pb-0">
    <span className={`absolute -left-6 top-1.5 h-[11px] w-[11px] rounded-full ring-4 ring-white ${dot}`} />
    <p className="m-0 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
    <p className="m-0 mt-0.5 text-sm leading-snug text-slate-700">{text}</p>
  </div>
);

const DriverCard = ({ driver, vehicle }) => {
  const isBot = driver.demo === "bot";
  const vehicleText = [vehicle?.model, vehicle?.type && vehicle.type[0].toUpperCase() + vehicle.type.slice(1)]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className={`rounded-2xl p-5 shadow-sm border ${
        isBot
          ? "border-violet-200 bg-gradient-to-br from-violet-50 via-white to-indigo-50"
          : "border-slate-100 bg-white"
      }`}
    >
      <h2 className="m-0 mb-4 text-base font-semibold text-slate-900">Your driver</h2>

      <div className="flex items-center gap-3">
        <div
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-bold text-white ${
            isBot ? "bg-gradient-to-br from-violet-500 to-indigo-600 shadow-md shadow-violet-200" : "bg-blue-600"
          }`}
        >
          {isBot ? <ThunderboltFilled /> : driver.name?.charAt(0)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-base font-semibold text-slate-900">{driver.name}</span>
            {isBot && (
              <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                ShipGoods pilot
              </span>
            )}
          </div>
          {vehicleText && <p className="m-0 mt-0.5 text-sm text-slate-500">{vehicleText}</p>}
        </div>
        {vehicle?.numberPlate && (
          <span className="shrink-0 rounded-md border-2 border-slate-800 bg-amber-300 px-2 py-0.5 font-mono text-xs font-bold tracking-wider text-slate-900">
            {vehicle.numberPlate}
          </span>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between rounded-xl bg-white/70 border border-slate-100 px-3 py-2 text-xs">
        <span className="text-slate-400">License</span>
        <span className="font-mono font-medium text-slate-700">{driver.licenseNumber}</span>
      </div>

      {isBot && (
        <div className="mt-3 flex gap-3 rounded-xl bg-violet-600/5 border border-violet-100 px-3 py-3">
          <ThunderboltFilled className="mt-0.5 text-violet-500" />
          <div>
            <p className="m-0 text-sm font-semibold text-violet-900">Live showcase drive</p>
            <p className="m-0 mt-1 text-xs leading-relaxed text-violet-800/80">
              {driver.name?.split(" ")[0]} took your pickup instantly and is driving the real road
              route on the map. A few minutes before arriving, ShipGoods calls you on your phone
              and here in the app.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

const BookingPage = ({ booking }) => {
  const [currentStep, setCurrentStep] = useState(0);
  const [currentBooking, setCurrentBooking] = useState(booking);
  const [isPaymentModalVisible, setPaymentModalVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isPaymentCompleted, setPaymentCompleted] = useState(booking.paymentId);
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const socket = useSocket();

  // "Cancelled" isn't a step on the way to delivery: it only replaces the
  // tail of the timeline when the booking was actually cancelled.
  const isCancelled = currentBooking.status === "cancelled";
  const steps = [
    { title: "Pending", description: "Looking for a driver" },
    { title: "Accepted", description: "Driver is on the way" },
    { title: "Arrived", description: "Driver is at pickup" },
    { title: "Collected", description: "Goods are in transit" },
    isCancelled
      ? { title: "Cancelled", description: "This booking was cancelled" }
      : { title: "Completed", description: "Delivered" },
  ];

  useEffect(() => {
    const initialStep = steps.findIndex(
      (step) => step.title.toLowerCase() === currentBooking.status.toLowerCase()
    );
    setCurrentStep(initialStep !== -1 ? initialStep : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBooking.status]);

  useEffect(() => {
    if (!socket) return;

    socket.emit("registerUser", booking.userId);

    const handleStatusUpdate = (data) => {
      if (data.bookingId === booking._id) {
        setCurrentBooking((prevBooking) => ({
          ...prevBooking,
          status: data.newStatus,
        }));
      }
    };

    socket.on("statusUpdated", handleStatusUpdate);

    return () => {
      socket.off("statusUpdated", handleStatusUpdate);
    };
  }, [booking._id, socket]);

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
    if (currentBooking.isScheduled && currentBooking.status === "accepted") {
      return (
        <Result
          className="mt-10"
          status="info"
          title="Booking is not started yet!"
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

    if (currentBooking.status === "cancelled") {
      return (
        <Result
          className="mt-10"
          status="info"
          title="Oh no, the booking has been cancelled!"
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
          className="mt-10"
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
              bookingId={booking._id}
              initialRating={booking?.rating}
            />,
          ]}
        />
      );
    }

    return null;
  };

  return (
    <div className="flex flex-col lg:flex-row min-h-screen">
      <div className="lg:w-1/3 bg-slate-50 p-4 sm:p-6 mb-6 lg:mb-0 border-r border-slate-200 space-y-4">
        <div className="rounded-2xl bg-white p-5 shadow-sm border border-slate-100">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <p className="m-0 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Booking status
              </p>
              <h1 className="m-0 mt-1 text-xl font-bold text-slate-900">
                {STATUS_LABEL[currentBooking.status] || currentBooking.status}
              </h1>
            </div>
            <Tag
              color={STATUS_COLOR[currentBooking.status] || "default"}
              className="m-0 rounded-full px-3 py-0.5 text-xs font-semibold capitalize"
            >
              {currentBooking.status}
            </Tag>
          </div>

          <Steps
            direction="vertical"
            size="small"
            current={currentStep}
            status={isCancelled ? "error" : undefined}
            items={steps}
          />
        </div>

        <div className="rounded-2xl bg-white p-5 shadow-sm border border-slate-100">
          <h2 className="m-0 mb-4 text-base font-semibold text-slate-900">Trip details</h2>

          <div className="grid grid-cols-3 gap-2 mb-4">
            <Stat label="Distance" value={`${currentBooking.distance} km`} />
            {/* Duration is stored in seconds (NearByCard sends totalTime * 60). */}
            <Stat label="Duration" value={`${Math.round(Number(currentBooking.duration) / 60)} min`} />
            <Stat label="Price" value={`₹${Math.round(Number(currentBooking.price))}`} accent />
          </div>

          <div className="relative pl-6">
            <span className="absolute left-[5px] top-2 bottom-2 w-px bg-slate-200" />
            <Place dot="bg-emerald-500" label="Pickup" text={currentBooking.srcText} />
            <Place dot="bg-rose-500" label="Drop" text={currentBooking.destnText} />
          </div>

          <p className="m-0 mt-3 text-[11px] text-slate-400">
            Booking ID{" "}
            <span className="font-mono text-slate-500">
              #{String(currentBooking._id).slice(-8).toUpperCase()}
            </span>
          </p>
        </div>

        {currentBooking.driverId && (
          <DriverCard driver={currentBooking.driverId} vehicle={currentBooking.vehicleId} />
        )}
      </div>

      <div className="lg:w-2/3 bg-white rounded-lg overflow-hidden h-[calc(100vh-var(--nav-height))] lg:sticky lg:top-[var(--nav-height)]">
        {renderResult() || <DriverTracking booking={currentBooking} />}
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
