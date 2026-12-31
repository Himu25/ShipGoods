import React, { useState } from "react";
import { Rate, message } from "antd";
import Cookies from "js-cookie";

const RatingComponent = ({ bookingId, initialRating }) => {
  const [rating, setRating] = useState(initialRating || 0);
  const [saved, setSaved] = useState(Boolean(initialRating));

  const handleRatingChange = async (value) => {
    setRating(value);
    setSaved(false);

    try {
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_BASE_URL}/api/booking/${bookingId}/rate`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Cookies.get("token")}`,
          },
          body: JSON.stringify({ rating: value }),
        }
      );

      if (!response.ok) {
        throw new Error("Failed to update rating");
      }

      setSaved(true);
    } catch (error) {
      console.error("Error updating rating:", error);
      message.error("Couldn’t save your rating. Please try again.");
    }
  };

  return (
    <div className="rating-container pt-8 flex flex-col items-center">
      <h3 className="text-lg font-semibold mb-2">Rate this delivery</h3>
      <Rate
        value={rating}
        onChange={handleRatingChange}
      />
      <p className="mt-2 min-h-5 text-sm text-[var(--sg-sub)]" role="status">
        {saved && "Thanks, your rating is saved"}
      </p>
    </div>
  );
};

export default RatingComponent;
