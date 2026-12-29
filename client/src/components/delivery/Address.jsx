import { useEffect, useRef, useState } from "react";
import { FiArrowUpLeft, FiMapPin, FiSearch, FiX } from "react-icons/fi";
import { useMapEvents } from "react-leaflet";
import axios from "axios";
import BaseMap from "../map/BaseMap";
import { DEFAULT_CENTER, INDIA_BOUNDS, isInIndia } from "@/utils/mapIcons";
import useAddressSearch from "./useAddressSearch";
import s from "./Delivery.module.css";

const reverseEndpoint = "https://nominatim.openstreetmap.org/reverse";

export async function describePoint(point) {
  const [lat, lon] = point;
  try {
    const { data } = await axios.get(reverseEndpoint, {
      params: { lat, lon, format: "json" }, timeout: 6500,
    });
    if (data.address?.country_code && data.address.country_code !== "in") return null;
    if (data.display_name) return { point, text: data.display_name };
  } catch {
    // Coordinates still identify the selected point if reverse geocoding fails.
  }
  return { point, text: point.map(n => n.toFixed(5)).join(", ") };
}

function Match({ title, query }) {
  const index = title.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return title;
  const end = index + query.length;
  return <>{title.slice(0, index)}<mark>{title.slice(index, end)}</mark>{title.slice(end)}</>;
}

export function Address({ label, address, onChange, onPin, inputRef }) {
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [active, setActive] = useState(-1);
  const row = useRef(null);
  const list = useRef(null);
  const id = label.toLowerCase();
  const listId = id + "-suggestions";
  const query = open && !composing && !address.point ? address.text.trim() : "";
  const { places, busy, error } = useAddressSearch(query);
  const selected = places[active];

  // The on-screen keyboard can resize the visual viewport without changing
  // the layout viewport. Keep both the input and suggestions in view.
  const visible = !!query;
  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const field = row.current;
    const layout = field.closest("." + s.layout);
    const panel = field.closest("." + s.panel);
    const workspace = field.closest("." + s.workspace);
    function fit() {
      const height = viewport?.height ?? window.innerHeight;
      const bottom = (viewport?.offsetTop ?? 0) + height;
      layout.style.setProperty("--keyboard-space", Math.max(0, window.innerHeight - bottom) + "px");
      layout.classList.toggle(s.compact, height < 330);
      const room = () => {
        const scroller = getComputedStyle(workspace).display === "contents" ? panel : workspace;
        const edge = Math.min(bottom, scroller.getBoundingClientRect().bottom);
        return edge - field.getBoundingClientRect().bottom - 18;
      };
      if (room() < 220) field.scrollIntoView({ block: "start" });
      field.style.setProperty("--suggestion-space", Math.max(60, room()) + "px");
    }
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    window.addEventListener("resize", fit);
    return () => {
      layout.style.removeProperty("--keyboard-space");
      layout.classList.remove(s.compact);
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, [open, visible]);

  useEffect(() => {
    if (selected) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, selected]);

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function choose(place) {
    close();
    onChange({ text: place.text, point: place.point });
    inputRef.current.blur();
  }

  function keyDown(event) {
    if (event.nativeEvent.isComposing || composing) return;
    if (event.key === "Escape" && visible) {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!address.text.trim() || address.point) return;
      event.preventDefault();
      setOpen(true);
      if (!places.length) return;
      const next = event.key === "ArrowDown" ? active + 1 : Math.max(0, active) - 1;
      setActive((next + places.length) % places.length);
    } else if (event.key === "Enter" && (address.point || visible)) {
      event.preventDefault();
      if (address.point) event.currentTarget.blur();
      else if (places.length) choose(selected || places[0]);
    }
  }

  const status = busy ? "Finding addresses…"
    : error ? "Search unavailable. Edit the address to retry or use the map pin."
    : !places.length ? "No matches in India. Add a city or try a PIN code."
    : "";

  return (
    <div className={s.stop} ref={row}>
      <div className={s.address}>
        <span className={s.dot} data-stop={id} />
        <div className={s.field}>
          <label htmlFor={id}>{label}</label>
          <input ref={inputRef} id={id} type="text" autoComplete="off" enterKeyHint="done"
            role="combobox" aria-autocomplete="list" aria-expanded={visible}
            aria-controls={visible ? listId : undefined}
            aria-activedescendant={selected ? listId + "-" + active : undefined}
            placeholder={"Enter " + id + " address"} value={address.text} title={address.text}
            onFocus={event => {
              setOpen(true);
              if (address.point) event.target.select();
            }}
            onClick={() => setOpen(true)} onBlur={close} onKeyDown={keyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={event => {
              setActive(-1);
              setOpen(true);
              onChange({ text: event.target.value });
            }} />
        </div>
        {address.text && (
          <button className={s.icon} type="button" aria-label={"Clear " + id}
            onClick={() => { onChange({ text: "" }); inputRef.current.focus(); }}><FiX /></button>
        )}
        <button type="button" className={s.icon} aria-label={"Set " + id + " on map"}
          title={"Set " + id + " on map"} onClick={onPin}><FiMapPin /></button>
      </div>
      {visible && (
        <div className={s.suggestions} onMouseDown={event => event.preventDefault()}>
          <div className={s.searchStatus} role="status">
            {status ? <>{busy ? <span className={s.spin} /> : <FiSearch />}{status}</>
              : <span className="sr-only">{places.length} suggestions for {id}</span>}
          </div>
          <ul ref={list} id={listId} aria-label={label + " addresses"} role="listbox" aria-busy={busy}>
            {places.map((place, index) => (
              <li key={place.text} id={listId + "-" + index} role="option" aria-selected={index === active}
                onClick={() => choose(place)}>
                <span className={s.placeIcon}><FiMapPin /></span>
                <div>
                  <strong><Match title={place.title} query={query} /></strong>
                  <small>{place.detail}</small>
                </div>
                <FiArrowUpLeft aria-hidden />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PickerEvents({ onMove }) {
  useMapEvents({
    click(event) { event.target.panTo(event.latlng); },
    moveend(event) {
      const { lat, lng } = event.target.getCenter();
      onMove([lat, lng]);
    },
  });
  return null;
}

export function PinPicker({ label, center, onClose, onSelect }) {
  const dialog = useRef(null);
  const [point, setPoint] = useState(center || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  async function select() {
    setBusy(true);
    const place = point && isInIndia(...point) && await describePoint(point);
    if (!dialog.current?.open) return;
    if (place) onSelect(place);
    else setError("Choose a location in India.");
    setBusy(false);
  }

  return (
    <dialog ref={dialog} aria-label={"Choose " + label} className={s.picker} onCancel={onClose}>
      <header><strong>Set {label}</strong><button className={s.icon} onClick={onClose} aria-label="Close map"><FiX /></button></header>
      <div className={s.canvas} style={{ pointerEvents: busy ? "none" : undefined }}>
        <BaseMap center={center || DEFAULT_CENTER} zoom={center ? 15 : 6} maxBounds={INDIA_BOUNDS}>
          <PickerEvents onMove={setPoint} />
        </BaseMap>
        <span className={s.pin} aria-hidden="true">
          <span className={"sg-pin sg-pin--" + (label === "pickup" ? "pickup" : "dropoff")}><span /></span>
        </span>
      </div>
      <footer>
        <p role="status">{error || "Move the map or tap to position the pin."}</p>
        <button className={s.primary} onClick={select} disabled={busy || !point}>
          {busy && <span className={s.spin} />}Confirm {label}
        </button>
      </footer>
    </dialog>
  );
}
