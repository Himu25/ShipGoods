import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDistance, formatFare, formatMinutes } from "../src/utils/format.js";

test("fares keep paise only when there are some", () => {
  assert.equal(formatFare(1828), "₹1,828");
  assert.equal(formatFare("66.5"), "₹66.50");
  assert.equal(formatFare(99.999), "₹100");
});

test("distances and times read naturally", () => {
  assert.equal(formatDistance(80.79), "81 km");
  assert.equal(formatDistance("3.42"), "3.4 km");
  assert.equal(formatDistance(9.99), "10 km");
  assert.equal(formatMinutes(0.2), "1 min");
  assert.equal(formatMinutes(79), "1 hr 19 min");
  assert.equal(formatMinutes(119.7), "2 hr");
});
