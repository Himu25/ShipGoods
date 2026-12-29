import assert from "node:assert/strict";
import test from "node:test";
import { roadGlide } from "../src/utils/geo.js";

const route = { points: [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0]] };
const start = { route, lat: 0, lng: 0, nextIndex: 1 };
const end = { route, latitude: 0.001, longitude: 0, nextIndex: 4, heading: 270 };

test("a delayed fix follows every bend instead of crossing the block", () => {
  const glide = roadGlide(start, end);
  assert.equal(glide(0.15).lat, 0);
  assert.equal(glide(0.15).heading, 90);
  assert.equal(glide(0.5).lng, 0.001);
  assert.equal(glide(0.5).heading, 0);
  assert.equal(glide(0.85).lat, 0.001);
  assert.equal(glide(1).nextIndex, 4);
  assert.equal(glide(1).lng, 0);
});

test("a new fix during animation continues from the current segment", () => {
  const mid = roadGlide(start, { ...end, latitude: 0.0008, longitude: 0.001, nextIndex: 2 })(0.8);
  const glide = roadGlide({ ...mid, route }, end);
  assert.equal(mid.nextIndex, 2);
  assert.deepEqual(glide(0), mid);
  assert.equal(glide(0.2).lng, 0.001);
  assert.equal(glide(0.7).lat, 0.001);
});

test("stationary updates stay finite and different routes never get joined", () => {
  const stopped = { route, lat: end.latitude, lng: end.longitude, nextIndex: 4 };
  assert.deepEqual(roadGlide(stopped, end)(0.5), { lat: 0.001, lng: 0, nextIndex: 4, heading: 270 });
  assert.equal(roadGlide(start, { ...end, route: { points: [] } }), null);
  assert.equal(roadGlide({}, {}), null);
});
