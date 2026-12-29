"use client";

import { useEffect, useRef, useState } from "react";
import { FiMaximize2, FiX } from "react-icons/fi";
import s from "./ExpandableMap.module.css";

export function useMapDisplay(breakpoint) {
  const query = `(max-width: ${breakpoint}px)`;
  const [compact, setCompact] = useState(() => window.matchMedia(query).matches);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [query]);

  return { preview: compact && !expanded, expanded, setExpanded };
}

export function MapHeader({ title, subtitle, onClose }) {
  return (
    <header className={s.header}>
      <div>
        {title}
        {subtitle && <p role="status">{subtitle}</p>}
      </div>
      <button type="button" className={s.control} aria-label="Close map" onClick={onClose}>
        <FiX aria-hidden="true" />
      </button>
    </header>
  );
}

export default function ExpandableMap({ display, title, subtitle, children }) {
  const { expanded, setExpanded, preview } = display;
  const dialog = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    if (!expanded) return;
    dialog.current.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [expanded]);

  function restorePreview() {
    setExpanded(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return (
    <div className={s.frame} data-preview={preview}>
      {!expanded && children}
      <button type="button" className={s.control} aria-label="Expand map" title="Expand map"
        ref={trigger} aria-haspopup="dialog" onClick={() => setExpanded(true)}>
        <FiMaximize2 aria-hidden="true" />
      </button>
      <dialog ref={dialog} className={s.fullscreen} aria-label="Delivery map" onClose={restorePreview}>
        {expanded && (
          <>
            <MapHeader title={title} subtitle={subtitle} onClose={() => dialog.current.close()} />
            {children}
          </>
        )}
      </dialog>
    </div>
  );
}
