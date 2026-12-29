// Answers policy questions from knowledge/support-faq.md, so the agent quotes
// our own words. Numbers that are configurable are filled in here, which keeps
// the spoken policy and the enforced policy the same.
import fs from "node:fs";
import {
  cancellationFee, pickupChangeMaxMeters, pickupWaitSeconds,
} from "../../config/policies.js";
import { FARES, SURCHARGES } from "../../config/price.js";

const raw = fs.readFileSync(new URL("../../../knowledge/support-faq.md", import.meta.url), "utf8");
const MAX_SECTIONS = 2;
const STOP_WORDS = new Set(["the", "and", "for", "you", "can", "how", "what", "hai", "kya", "mera", "meri", "main", "with"]);

function sections() {
  const values = {
    cancelFee: cancellationFee(),
    waitMinutes: Math.round(pickupWaitSeconds() / 6) / 10,
    pickupChangeKm: pickupChangeMaxMeters() / 1000,
    fares: Object.entries(FARES)
      .map(([type, f]) => `${type} ${f.base} rupees for the first ${f.includedKm} km, then ${f.perKm} rupees per km`).join("; "),
    nightPercent: SURCHARGES.night * 100,
    rainPercent: SURCHARGES.rain * 100,
    longPercent: SURCHARGES.longDistance * 100,
  };
  return raw
    .replace(/\{\{(\w+)\}\}/g, (match, key) => values[key] ?? match)
    .split(/\n(?=## )/)
    .filter((part) => part.startsWith("## "));
}

/** The best matching sections, or null when nothing matches. */
export function findPolicy(question) {
  const terms = String(question || "").toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((term) => term.length > 2 && !STOP_WORDS.has(term));
  const ranked = sections()
    .map((section) => {
      const lower = section.toLowerCase();
      const heading = lower.split("\n", 1)[0];
      return { section, score: terms.reduce((sum, t) => sum + (heading.includes(t) ? 3 : lower.includes(t) ? 1 : 0), 0) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SECTIONS);
  return ranked.length ? ranked.map(({ section }) => section.replace(/^## .*\n+/, "").trim()).join(" ") : null;
}
