import { useEffect, useState } from "react";
import axios from "axios";
import { fetchRoadRoute } from "@/utils/geo";

export const api = process.env.NEXT_PUBLIC_API_BASE_URL + "/api/";

async function available({ pickup }, signal) {
  const [latitude, longitude] = pickup;
  const { data } = await axios.post(api + "nearby-drivers", {
    startLocation: { latitude, longitude }, includeOffline: true,
  }, { signal });
  const online = Array.isArray(data) ? data : data?.online;
  if (!Array.isArray(online)) throw new Error();
  return {
    online: online.filter(driver => !driver.demo && driver.vehicleDetails?.type),
    offline: Array.isArray(data.offline) ? data.offline : [],
  };
}

async function road({ pickup, dropoff }, signal) {
  const route = await fetchRoadRoute(pickup, dropoff, signal);
  if (!(route.distanceKm >= 0.01 && route.durationMin > 0)) throw new Error();
  return route;
}

// The server measures and prices the trip; its signed quote is sent back when
// booking.
async function quote({ pickup, dropoff, type }, signal) {
  const { data } = await axios.post(api + "get-price", {
    src: { lat: pickup[0], lng: pickup[1] },
    dest: { lat: dropoff[0], lng: dropoff[1] },
    vehicleType: type,
  }, { signal });
  const { price, quoteToken } = data?.data || {};
  if (!(price > 0) || !quoteToken) throw new Error();
  return { price, quoteToken };
}

// Each response belongs to one exact set of inputs. Changing an address
// immediately invalidates the previous fare, even before effects run.
function useRequest(load, params, refreshMs = 0) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState(null);
  const key = params && JSON.stringify(params);
  useEffect(() => {
    if (!key) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      const request = new AbortController();
      const abort = () => request.abort();
      controller.signal.addEventListener("abort", abort);
      const timeout = setTimeout(abort, 12000);
      try {
        const data = await load(JSON.parse(key), request.signal);
        if (!controller.signal.aborted) setResult({ key, attempt, data });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ key, attempt, error: err.response?.status || true });
      } finally {
        clearTimeout(timeout);
        controller.signal.removeEventListener("abort", abort);
        pending = false;
      }
    }
    refresh();
    const refreshVisible = () => { if (!document.hidden) refresh(); };
    if (!refreshMs) return () => controller.abort();
    const interval = setInterval(refreshVisible, refreshMs);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshVisible);
      controller.abort();
    };
  }, [load, key, attempt, refreshMs]);
  const current = key && result?.key === key && result.attempt === attempt;
  return {
    data: current ? result.data : null,
    error: current && result.error,
    loading: Boolean(key && !current),
    retry: () => retry(n => n + 1),
  };
}

export function useDelivery(pickup, dropoff, type) {
  const same = pickup && dropoff && pickup.join() === dropoff.join();
  const fleet = useRequest(available, pickup && { pickup }, 15000);
  const drivers = {
    ...fleet,
    offline: fleet.data?.offline.filter(driver => driver.vehicleDetails?.type === type) || [],
    data: fleet.data?.online.filter(driver => driver.vehicleDetails.type === type),
  };
  const route = useRequest(road, pickup && dropoff && !same && { pickup, dropoff });
  const distance = route.data?.distanceKm.toFixed(2);
  const duration = route.data?.durationMin.toFixed(2);
  const fare = useRequest(quote, route.data && { pickup, dropoff, type });
  return { drivers, route, fare, same, distance, duration };
}
