import { cookies } from "next/headers";
import BookingWrap from "@/components/booking/BookingWrap";

export default async function page({ params }) {
  const { id } = params;
  const cookieStore = cookies();
  const token = cookieStore.get("token");

  const fetchBookingDetails = async () => {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_BASE_URL}/api/booking/${id}`, {
      method: "GET",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token.value}`,
      },
    });

    if (!res.ok) {
      throw new Error("Failed to fetch booking details");
    }

    return res.json();
  };

  let bookingDetails;
  try {
    bookingDetails = await fetchBookingDetails();
  } catch (error) {
    console.error(error);
    return (
      <div className="mx-auto max-w-md p-8 text-center">
        <p role="alert">Couldn’t load your booking information.</p>
        <a className="mt-4 inline-block font-semibold text-blue-700" href="">Try again</a>
      </div>
    );
  }

  return (
    <>
      <BookingWrap booking={bookingDetails.booking} />
    </>
  );
}
