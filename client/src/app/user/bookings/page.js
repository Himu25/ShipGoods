import { cookies } from "next/headers";
import Bookings from "@/components/Bookings";
import s from "@/components/Bookings.module.css";

export default async function Page() {
  const token = cookies().get("token")?.value;
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_BASE_URL}/api/bookings`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error("Failed to fetch bookings");

    const bookings = await res.json();
    // Keep contact information and support credentials out of the list payload.
    const summaries = bookings.map(({
      _id, vehicleType, status, createdAt, srcText, destnText, price, distance,
      duration, isScheduled, scheduledTime, startedAt, offerExpiresAt, demo,
    }) => ({
      _id, vehicleType, status, createdAt, srcText, destnText, price, distance,
      duration, isScheduled, scheduledTime, startedAt, offerExpiresAt, demo,
    }));
    return <Bookings bookings={summaries} serverTime={Date.now()} />;
  } catch (error) {
    console.error(error);
    return (
      <div className={s.page}>
        <section className={s.empty}>
          <h2 role="alert">Couldn’t load your bookings</h2>
          <a className={s.secondary} href="/user/bookings">Try again</a>
        </section>
      </div>
    );
  }
}
