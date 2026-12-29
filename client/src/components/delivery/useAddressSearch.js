import axios from "axios";
import { useEffect, useState } from "react";
import { isInIndia } from "@/utils/mapIcons";

const endpoint = process.env.NEXT_PUBLIC_PHOTON_URL || "https://photon.komoot.io/api/";
const DEBOUNCE_MS = 300;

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

export default function useAddressSearch(query) {
  const [result, setResult] = useState(null);

  useEffect(() => {
    setResult(null);
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const { data } = await axios.get(endpoint, {
          params: { q: query, countrycode: "IN", lang: "en", limit: 6 },
          timeout: 8000, signal,
        });
        if (!signal.aborted) setResult({ query, places: suggestions(data.features) });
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
