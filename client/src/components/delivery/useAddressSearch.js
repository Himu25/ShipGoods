import axios from "axios";
import { useEffect, useRef, useState } from "react";
import { isInIndia } from "@/utils/mapIcons";
import { api } from "./useDelivery";

const endpoint = process.env.NEXT_PUBLIC_PHOTON_URL || "https://photon.komoot.io/api/";
const DEBOUNCE_MS = 400;

function suggestions(features) {
  const places = new Map();
  for (const feature of features) {
    const p = feature.properties;
    const [lng, lat] = feature.geometry?.coordinates || [];
    if (p?.countrycode?.toUpperCase() !== "IN") continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !isInIndia(lat, lng)) continue;

    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const parts = [p.name, street, p.locality, p.district, p.city, p.county, p.state, p.postcode];
    const [title, ...rest] = new Set(parts.filter(Boolean));
    if (!title) continue;
    const detail = rest.join(", ") || "India";
    const text = title + ", " + detail;
    if (!places.has(text)) places.set(text, { title, detail, text, point: [lat, lng] });
  }
  return [...places.values()].slice(0, 5);
}

/** Google knows far more shops and buildings than OpenStreetMap. */
async function searchGoogle(query, near, signal) {
  const { data } = await axios.get(api + "places/search", {
    params: { q: query, ...(near && { lat: near[0], lng: near[1] }) }, timeout: 6000, signal,
  });
  return data.places
    .filter(p => isInIndia(p.lat, p.lng))
    .map(p => {
      const title = p.name || p.address;
      const detail = (p.address || "").replace(title + ", ", "") || "India";
      return { title, detail, text: [...new Set([title, detail])].join(", "), point: [p.lat, p.lng] };
    });
}

async function searchOpenStreetMap(query, near, signal) {
  const { data } = await axios.get(endpoint, {
    params: { q: query, countrycode: "IN", lang: "en", limit: 6, ...(near && { lat: near[0], lon: near[1] }) },
    timeout: 8000, signal,
  });
  return suggestions(data.features);
}

/** `near` ([lat, lng]) puts matches around the customer first. */
export default function useAddressSearch(query, near) {
  const nearRef = useRef(near);
  nearRef.current = near;
  const [result, setResult] = useState(null);

  useEffect(() => {
    setResult(null);
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const google = await searchGoogle(query, nearRef.current, signal).catch(() => []);
        if (signal.aborted) return;
        const places = google.length ? google : await searchOpenStreetMap(query, nearRef.current, signal);
        if (!signal.aborted) setResult({ query, places });
      } catch {
        if (!signal.aborted) setResult({ query, error: true });
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  // A response for a previous value must never be selectable during debounce.
  const current = query && result?.query === query ? result : null;
  return { places: current?.places || [], error: current?.error, busy: !!query && !current };
}
