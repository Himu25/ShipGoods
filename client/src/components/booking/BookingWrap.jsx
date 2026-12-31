"use client";
import React from "react";
import { ConfigProvider } from "antd";
import { Elements } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import BookingPage from "./BookingDetails";

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLIC_KEY);

// The same values as the --sg tokens; antd needs real colors to work from.
const theme = {
  token: {
    colorPrimary: "#154fea",
    colorSuccess: "#09a477",
    colorError: "#c9303c",
    colorText: "#102244",
    colorTextDescription: "#55637a",
    borderRadius: 10,
    controlHeight: 44,
    fontFamily: "inherit",
  },
  components: {
    Button: { fontWeight: 600, paddingInline: 20 },
    Rate: { starBg: "#cdd3dc", starSize: 28 },
  },
};

const BookingWrap = ({ booking }) => {
  return (
    <ConfigProvider theme={theme}>
      <Elements stripe={stripePromise}>
        <BookingPage booking={booking} />
      </Elements>
    </ConfigProvider>
  );
};

export default BookingWrap;
