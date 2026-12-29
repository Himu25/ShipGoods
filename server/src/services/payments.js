// Everything that talks to Stripe. A payment only counts once Stripe itself
// confirms it; an id sent by a browser is never trusted on its own.
import Stripe from "stripe";
import Booking from "../models/Booking.js";

let stripe;
// Created on first use: env is loaded by then, and a missing key fails the
// request rather than the whole server at import time.
export const getStripe = () => (stripe ||= new Stripe(process.env.STRIPE_SECRET_KEY));
/** Tests swap in a fake client. */
export const setStripe = (client) => { stripe = client; };

export class PaymentError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Rupees the customer owes now: the fare once delivered, or the fee on a
 * booking cancelled late. */
export function amountDue(booking) {
  if (booking.demo || booking.paidAt) return 0;
  if (booking.status === "completed") return booking.price || 0;
  if (booking.status === "cancelled") return booking.cancellationFee || 0;
  return 0;
}

const paise = (rupees) => Math.round(rupees * 100);

/** Checks a PaymentIntent with Stripe and records it on the booking. */
export async function recordPayment(booking, paymentId) {
  if (booking.paidAt) return booking;
  let intent;
  try {
    intent = await getStripe().paymentIntents.retrieve(paymentId);
  } catch (error) {
    if (error.type === "StripeInvalidRequestError") {
      throw new PaymentError("payment_not_found", "We couldn't find that payment.", 400);
    }
    throw error;
  }
  const matches =
    intent.status === "succeeded" &&
    intent.currency === "inr" &&
    intent.metadata?.bookingId === String(booking._id) &&
    intent.amount_received >= paise(amountDue(booking)) &&
    intent.amount_received > 0;
  if (!matches) throw new PaymentError("payment_unverified", "This payment doesn't match the booking.", 400);
  return Booking.findByIdAndUpdate(
    booking._id,
    { paymentId: intent.id, paidAmount: intent.amount_received / 100, paidAt: new Date() },
    { new: true }
  );
}

/** A PaymentIntent for what is owed. Reuses the open one, so a retry after a
 * dropped connection can't charge the customer twice. */
export async function preparePayment(booking) {
  if (booking.paidAt) return { alreadyPaid: true };
  const due = amountDue(booking);
  if (!(due > 0)) throw new PaymentError("nothing_due", "There is nothing to pay for this booking right now.");

  const previousId = booking.paymentIntentId || booking.paymentId;
  if (previousId) {
    const previous = await getStripe().paymentIntents.retrieve(previousId).catch(() => null);
    if (previous?.status === "succeeded") {
      await recordPayment(booking, previous.id);
      return { alreadyPaid: true };
    }
    if (previous && previous.status !== "canceled" && previous.amount === paise(due)) {
      return { clientSecret: previous.client_secret };
    }
  }
  const intent = await getStripe().paymentIntents.create({
    amount: paise(due),
    currency: "inr",
    metadata: { bookingId: String(booking._id) },
  });
  await Booking.updateOne({ _id: booking._id }, { paymentIntentId: intent.id });
  return { clientSecret: intent.client_secret };
}
