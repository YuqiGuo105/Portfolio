"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import GlobeLib from "react-globe.gl";
import { supabase as supabaseClient } from "../supabase/supabaseClient";
import { createGlobeTileLayer, loadBaseTexture } from "../lib/globeTileLayer.mjs";
import { DETAILED_TEXTURE_WIDTH, GLOBE_HD_CREDIT, wantsDetailedTexture } from "../lib/globeTiles.mjs";
import { AREA_MILES, loadWorld, projectMarkers, pinRequestFor, MARKER_LIMIT, WORLD_REFRESH_MS, showsApproximateAreas } from "../lib/globePins.mjs";
import { createPinLayer } from "../lib/globePinLayer.mjs";
import { bindGlobeMotion } from "../lib/globeMotion.mjs";
import { Maximize2, Minimize2, Minus, Plus, RotateCcw } from "lucide-react";

/* ============================================================
   RotatingGlobe
   - Primary path: typed Analytics API with viewport-aware LOD.
   - Legacy Supabase discovery remains only for callers without apiBase.
   - Falls back to the cached `pins` prop when the API is unavailable.
   ============================================================ */

const DEBUG_PINS = false;
const log = (...a) => {
  if (DEBUG_PINS) console.log("[RotatingGlobe:pins]", ...a);
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// The globe renders at roughly 300–600 CSS px. A 2K equirectangular texture
// covers the whole-globe view on standard screens; high-DPI desktops get 4K.
// Close-ups switch to imagery tiles, see src/lib/globeTileLayer.mjs.
// Capable high-DPI desktops then swap in the 8K texture once the globe is idle
// (2.6 MB; too large for many phone GPUs), so regional views are sharp and
// panning across them has nothing to load (see wantsDetailedTexture).
const GLOBE_TEXTURES = {
  small: { url: "/textures/earth_day_2k.jpg", width: 2048 },
  large: { url: "/textures/earth_day_4k.jpg", width: 4096 },
};
const DETAILED_GLOBE_TEXTURE = { url: "/textures/earth_day_8k.jpg", width: DETAILED_TEXTURE_WIDTH };
// The 8K download starts this long after the first texture is showing, when the page is idle.
const DETAILED_TEXTURE_DELAY_MS = 1500;
const pickGlobeTexture = () => {
  if (typeof window === "undefined") return GLOBE_TEXTURES.small;
  const devicePixels = Math.min(window.innerWidth, 1200) * (window.devicePixelRatio || 1);
  return devicePixels > 1400 ? GLOBE_TEXTURES.large : GLOBE_TEXTURES.small;
};

// three-globe's globe radius; OrbitControls distances are measured from its centre.
const GLOBE_RADIUS = 100;
// Camera-driven tile updates run at most this often (plus a trailing update).
const TILE_SYNC_MS = 80;
// Rings float 0.2% of the camera's height above the ground: clear of the globe and the tile shell for the
// depth test at every distance, and never above a close-up camera. Powers of two, so zooming re-renders
// the rings only now and then.
const ringAltitudeFor = (altitude) =>
  2 ** Math.round(Math.log2(clamp((Number(altitude) || 2.2) * 0.002, 0.00002, 0.004)));

const CREDIT_LINK = { color: "inherit", textDecoration: "underline", textUnderlineOffset: 2 };


const isFiniteNumber = (n) => Number.isFinite(n) && !Number.isNaN(n);

const normalizeLng = (lng) => {
  let x = Number(lng);
  if (!isFiniteNumber(x)) return 0;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
};

const pinIdentity = (pin) => {
  const lat = Number(pin?.lat ?? pin?.latitude);
  const lng = normalizeLng(Number(pin?.lng ?? pin?.longitude));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `${lat.toFixed(4)}|${lng.toFixed(4)}`;
};

const mergePinProjections = (baseline, focused) => {
  const merged = new Map();
  for (const pin of [...(baseline || []), ...(focused || [])]) {
    const key = pinIdentity(pin);
    if (key) merged.set(key, pin);
  }
  return Array.from(merged.values());
};

// Two pin lists with the same places and numbers, in the same order.
const samePins = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
  a.every((pin, i) => pin.lat === b[i].lat && pin.lng === b[i].lng && pin.count === b[i].count &&
    pin.label === b[i].label && pin.areaMiles === b[i].areaMiles);

const pickFiniteNumber = (...vals) => {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const guessFirstKey = (obj, keys) => {
  if (!obj) return null;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) return k;
  }
  return null;
};

const extractLatLngSmart = (row, prefer = {}) => {
  // Prefer "center_*" / "latitude|longitude" over generic "lat|lng"
  // because bucket tables may have "lat/lng" as indices, not coordinates.
  const lat = pickFiniteNumber(
    prefer.latKey ? row?.[prefer.latKey] : undefined,
    row?.center_lat,
    row?.centerLatitude,
    row?.latitude,
    row?.avg_lat,
    row?.pin_lat,
    row?.lat
  );
  const lng = pickFiniteNumber(
    prefer.lngKey ? row?.[prefer.lngKey] : undefined,
    row?.center_lng,
    row?.centerLongitude,
    row?.longitude,
    row?.avg_lng,
    row?.pin_lng,
    row?.lng
  );
  return { lat, lng };
};

const computeLevelFromAltitude = (alt) => {
  const a = Number(alt);
  if (!Number.isFinite(a)) return "world";
  // react-globe.gl altitude: ~0.8 (close) .. 4+ (far)
  if (a >= 2.2) return "world";
  if (a >= 1.25) return "continent";
  return "local";
};

const FOCUS_AREA_SCALE = 1.6; // ✅ enlarge focused area window
// The loading badge only shows when there are no pins yet and the first answer is slow.
const LOADING_DELAY_MS = 400;
const computeDeltaDeg = (level) => {
  const base = level === "world" ? 70 : level === "continent" ? 28 : 12;
  return base * FOCUS_AREA_SCALE;
};


// Stable empty default so the live-layer memos do not recompute on every render.
const NO_ITEMS = Object.freeze([]);

const RotatingGlobe = ({
  pins = NO_ITEMS,
  supabase = null,
  // Share a public world projection, requesting a viewport only for truncated lists.
  // Pass apiBase={null} and supabase={false} for prop-only data.
  apiBase = "/api/analytics",
  // Preferred time-window param ("7d" | "30d" | "90d" | "all"). `days`
  // is still accepted for older callers and translated below.
  window: windowProp = null,
  days = 30,
  // Live layer (src/lib/globeLive.js): guestbook flags, arrival pulses and people looking now.
  flags = NO_ITEMS,
  pulses = NO_ITEMS,
  peers = NO_ITEMS,
  // While `picking`, a click on the globe reports its { lat, lng } instead of doing nothing.
  picking = false,
  onPickLocation = null,
  // { lat, lng, key }: turn the globe to face this spot (a new key flies again).
  flyTo = null,
}) => {
  const sb = supabase ?? supabaseClient;
  const apiBaseClean = typeof apiBase === "string" ? apiBase.replace(/\/$/, "") : null;
  // Normalise to a single backend-friendly window string. If a caller
  // gives us neither, fall back to days=30 so we don't accidentally
  // request all-time data on first render.
  const windowParam = (() => {
    if (typeof windowProp === "string" && windowProp.length) return windowProp;
    if (days === 0 || days === "0") return "all";
    if (typeof days === "number" && Number.isFinite(days) && days > 0) return `${days}d`;
    return "30d";
  })();


  // --- Supabase server pins (bucket tables) ---
  const [serverPins, setServerPins] = useState([]);
  const [pinsLoading, setPinsLoading] = useState(false);
  // Avoid showing inaccurate fallback pins during initialization: wait for first server fetch
  const [initialServerPinsReady, setInitialServerPinsReady] = useState(false);
  const [serverPinsError, setServerPinsError] = useState(false);

  const pinCanvasRef = useRef(null);
  const layerRef = useRef(null);
  const motionRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const currentFetch = useRef(null);

  const initialFetchDoneRef = useRef(false);
  const loadingDelayRef = useRef(null);
  const pinSourceRef = useRef(null); // { table, cols }
  const fetchingRef = useRef(false);
  const fetchTimerRef = useRef(null);
  const lastFetchKeyRef = useRef("");
  const backendAbortRef = useRef(null);
  // The complete city projection for the selected time window. A focused
  // viewport response refreshes this baseline; it must never replace it.
  const backendWorldPinsRef = useRef([]);
  // Whether that world list holds every metro (see pinRequestFor), and when it was loaded.
  const backendWorldCompleteRef = useRef(false);
  const backendWorldAtRef = useRef(0);
  // Coarse key of the last focused window we sampled (POV center + zoom
  // bucket). Used to decide when a camera move warrants a re-fetch.
  const lastFocusKeyRef = useRef("");

  // globe
  const globeRef = useRef(null);
  const globeReadyAtRef = useRef(Infinity);
  const flightLifecycleRef = useRef({ generation: 0, request: null });
  const containerRef = useRef(null);
  const elCacheRef = useRef(new Map());
  const [size, setSize] = useState({ w: 1, h: 1 });
  const [globeTexture] = useState(pickGlobeTexture);

  // close-up imagery tiles (see src/lib/globeTileLayer.mjs)
  const tileLayerRef = useRef(null);
  const lastTileSyncRef = useRef(0);
  const baseTextureRef = useRef(null);
  const tileSyncTimerRef = useRef(null);
  const [areaView, setAreaView] = useState(false);
  // EOxCloudless close-ups are on screen, so their credit must be too.
  const [hdCredit, setHdCredit] = useState(false);
  const [ringAltitude, setRingAltitude] = useState(() => ringAltitudeFor(2.2));

  const userInteractedRef = useRef(false);

  const effectivePins = useMemo(() => {
    const hasSb = !!sb && typeof sb.from === "function";
    const hasRemoteSource = Boolean(apiBaseClean) || hasSb;
    if (!hasRemoteSource) return pins;

    // Keep the cached bootstrap visible while the first live request wakes a
    // cold backend. Once ready, the API response becomes authoritative.
    if (!initialServerPinsReady) return serverPins.length ? serverPins : pins;

    // If server fetch fails (RLS/columns/etc.), fall back to client-provided pins
    if (serverPinsError) return pins;

    return serverPins;
  }, [apiBaseClean, sb, pins, serverPins, initialServerPinsReady, serverPinsError]);

  const normalizedPins = useMemo(() => {
    const raw = Array.isArray(effectivePins) ? effectivePins : [];
    return raw
      .filter(p => !apiBaseClean || p.areaMiles === AREA_MILES)
      .map((p) => ({
        lat: Number(p.lat ?? p.latitude),
        lng: normalizeLng(Number(p.lng ?? p.longitude)),
        areaMiles: p.areaMiles,
        label: String(p.label || "Unknown"),
        count: Number(p.count ?? p.cnt ?? p.n ?? 1),
      }))
      .filter((p) => Math.abs(p.lat) <= 90 && isFiniteNumber(p.lng));
  }, [effectivePins, apiBaseClean]);


  /* ------------------ Supabase: discover + fetch ------------------ */


  const balancedSamplePins = (pinList, target = 120) => {
    const list = Array.isArray(pinList) ? pinList.slice() : [];
    if (!list.length) return [];

    const latBand = (lat) => {
      const a = Number(lat);
      if (a < -30) return 0;
      if (a < 0) return 1;
      if (a < 30) return 2;
      return 3;
    };

    const lngBin = (lng) => {
      let x = normalizeLng(Number(lng));
      x = x < 0 ? x + 360 : x; // [-180,180] -> [0,360)
      const bins = 12; // 30° each
      return Math.min(bins - 1, Math.floor((x / 360) * bins));
    };

    const buckets = new Map(); // key -> pins[]
    for (const p of list) {
      const key = `${latBand(p.lat)}|${lngBin(p.lng)}`;
      const arr = buckets.get(key);
      if (arr) arr.push(p);
      else buckets.set(key, [p]);
    }

    for (const arr of buckets.values()) {
      arr.sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0));
    }

    const keys = Array.from(buckets.keys()).sort((ka, kb) => {
      const a = buckets.get(ka)?.length || 0;
      const b = buckets.get(kb)?.length || 0;
      return b - a;
    });

    const out = [];
    while (out.length < target) {
      let progressed = false;
      for (const k of keys) {
        const arr = buckets.get(k);
        if (!arr?.length) continue;
        out.push(arr.shift());
        progressed = true;
        if (out.length >= target) break;
      }
      if (!progressed) break;
    }
    return out;
  };

  const discoverPinSource = async () => {
    if (!sb || typeof sb.from !== "function") return null;

    const candidates = ["visitor_pin_cells", "visitor_pins_grid_mv", "visitor_pin_region"];

    for (const table of candidates) {
      const { data, error } = await sb.from(table).select("*").limit(1);
      if (error) {
        log("table not available:", table, error?.message || error);
        continue;
      }

      const row = Array.isArray(data) && data.length ? data[0] : null;

      const latKey =
        (row &&
          guessFirstKey(row, ["center_lat", "centerLatitude", "latitude", "avg_lat", "pin_lat", "lat",
            "centerLatitude",
            "avg_lat",
            "pin_lat",
          ])) ||
        "latitude";
      const lngKey =
        (row &&
          guessFirstKey(row, ["center_lng", "centerLongitude", "longitude", "avg_lng", "pin_lng", "lng",
            "centerLongitude",
            "avg_lng",
            "pin_lng",
          ])) ||
        "longitude";
      const cntKey =
        (row && guessFirstKey(row, ["cnt", "count", "n", "hits", "visits"])) || "cnt";
      const levelKey = row ? guessFirstKey(row, ["level", "zoom_level", "grid_level", "tier"]) : null;

      const cols = { latKey, lngKey, cntKey, levelKey };

      pinSourceRef.current = { table, cols };
      log("pin source selected:", table, cols);
      return pinSourceRef.current;
    }

    pinSourceRef.current = null;
    return null;
  };

  const normalizeRowsToPins = (rows, preferCols = {}) => {
    const out = [];
    for (const r of rows || []) {
      const { lat, lng } = extractLatLngSmart(r, preferCols);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      let latFixed = lat;
      let lngFixed = lng;

      // If stored in radians, convert to degrees
      if (Math.abs(latFixed) <= 3.2 && Math.abs(lngFixed) <= 3.2) {
        latFixed = (latFixed * 180) / Math.PI;
        lngFixed = (lngFixed * 180) / Math.PI;
      }

      // Auto-fix swapped lat/lng if obvious
      if (Math.abs(latFixed) > 90 && Math.abs(latFixed) <= 180 && Math.abs(lngFixed) <= 90) {
        const tmp = latFixed;
        latFixed = lngFixed;
        lngFixed = tmp;
      }

      lngFixed = normalizeLng(lngFixed);

      if (!Number.isFinite(latFixed) || !Number.isFinite(lngFixed) || Math.abs(latFixed) > 90) continue;

      const cnt =
        Number(r?.[preferCols.cntKey]) ||
        Number(r?.cnt) ||
        Number(r?.count) ||
        Number(r?.n) ||
        Number(r?.hits) ||
        1;

      const label =
        (r?.region && String(r.region)) ||
        (r?.city && String(r.city)) ||
        (r?.country && String(r.country)) ||
        (r?.label && String(r.label)) ||
        "";

      out.push({
        lat: latFixed,
        lng: lngFixed,
        label: label ? `${label} · ${cnt}` : `${cnt}`,
        weight: 1,
        count: cnt,
      });
    }
    return out;
  };

  const getCurrentPOV = () => {
    try {
      const g = globeRef.current;
      if (!g || typeof g.pointOfView !== "function") return { lat: 0, lng: 0, altitude: 2.4 };
      const pov = g.pointOfView();
      return {
        lat: Number(pov?.lat) || 0,
        lng: normalizeLng(Number(pov?.lng) || 0),
        altitude: Number(pov?.altitude) || 2.4,
      };
    } catch {
      return { lat: 0, lng: 0, altitude: 2.4 };
    }
  };

  const fetchWorldBootstrapPins = async () => {
    if (!sb || typeof sb.from !== "function") return;
    if (!pinSourceRef.current) return;
    if (fetchingRef.current) return;

    const src = pinSourceRef.current;
    const cols = src.cols || {};
    const latCol = cols.latKey || "latitude";
    const lngCol = cols.lngKey || "longitude";
    const cntCol = cols.cntKey || "cnt";
    const levelCol = cols.levelKey || null;

    fetchingRef.current = true;

    if (loadingDelayRef.current) clearTimeout(loadingDelayRef.current);
    loadingDelayRef.current = setTimeout(() => setPinsLoading(true), LOADING_DELAY_MS);

    try {
      const limit = 6000; // pull enough to cover all buckets (table is already aggregated)
      const baseSelectCols = "*";

      const runQuery = async (withLevel) => {
        let q = sb.from(src.table).select(baseSelectCols);
        if (withLevel && levelCol) q = q.eq(levelCol, "world");

        let res = await q.order(cntCol, { ascending: false }).limit(limit);
        if (res?.error) res = await q.order("count", { ascending: false }).limit(limit);
        if (res?.error) res = await q.limit(limit);
        return res;
      };

      let res = await runQuery(true);
      if (res?.error) throw res.error;

      if (!res?.data?.length && levelCol) {
        res = await runQuery(false);
        if (res?.error) throw res.error;
      }

      const pinsAll = normalizeRowsToPins(res.data, { latKey: latCol, lngKey: lngCol, cntKey: cntCol });
      const pinsFinal = pinsAll.length ? pinsAll : normalizeRowsToPins(res.data, {});
      const balanced = balancedSamplePins(pinsFinal, 120);

      setServerPinsError(false);
      setServerPins(balanced);
    } catch (e) {
      log("bootstrap pins failed:", e?.message || e);
      setServerPinsError(true);
      setServerPins([]);
    } finally {
      fetchingRef.current = false;
      if (loadingDelayRef.current) {
        clearTimeout(loadingDelayRef.current);
        loadingDelayRef.current = null;
      }
      setPinsLoading(false);
      if (!initialFetchDoneRef.current) {
        initialFetchDoneRef.current = true;
        setInitialServerPinsReady(true);
      }
    }
  };



  const fetchPinsForFocusedArea = async (force = false) => {
    if (!sb || typeof sb.from !== "function") return;
    if (!pinSourceRef.current) return;
    if (fetchingRef.current && !force) return;

    const src = pinSourceRef.current;
    const { lat, lng, altitude } = getCurrentPOV();

    const level = computeLevelFromAltitude(altitude);
    const delta = computeDeltaDeg(level);

    const key = `${src.table}|${level}|${Math.round(lat * 10) / 10}|${Math.round(lng * 10) / 10}`;
    if (!force && key === lastFetchKeyRef.current) return;
    lastFetchKeyRef.current = key;

    // show loading if the fetch takes longer than LOADING_DELAY_MS (avoid flicker)
    if (loadingDelayRef.current) clearTimeout(loadingDelayRef.current);
    loadingDelayRef.current = setTimeout(() => setPinsLoading(true), LOADING_DELAY_MS);
    setServerPinsError(false);
    fetchingRef.current = true;

    const latMin = clamp(lat - delta, -89.9, 89.9);
    const latMax = clamp(lat + delta, -89.9, 89.9);
    const lngMin = normalizeLng(lng - delta);
    const lngMax = normalizeLng(lng + delta);

    const limit = level === "world" ? 220 : level === "continent" ? 700 : 1600; // wider window => allow more candidates

    const cols = src.cols || {};
    const latCol = cols.latKey || "latitude";
    const lngCol = cols.lngKey || "longitude";
    const cntCol = cols.cntKey || "cnt";
    const levelCol = cols.levelKey || null;

    try {
      // lat filter
      let q = sb.from(src.table).select("*").gte(latCol, latMin).lte(latCol, latMax);

      // lng range with antimeridian wrap
      if (lngMin <= lngMax) {
        q = q.gte(lngCol, lngMin).lte(lngCol, lngMax);
      } else {
        q = q.or(`${lngCol}.gte.${lngMin},${lngCol}.lte.${lngMax}`);
      }

      const runQuery = async (withLevel) => {
        let qq = q;
        if (withLevel && levelCol) qq = qq.eq(levelCol, level);

        // order by cnt -> fallback to count -> fallback to no order
        let res = await qq.order(cntCol, { ascending: false }).limit(limit);
        if (res?.error) res = await qq.order("count", { ascending: false }).limit(limit);
        if (res?.error) res = await qq.limit(limit);
        return res;
      };

      let res = await runQuery(true);
      if (res?.error) throw res.error;

      if (!res?.data?.length && levelCol) {
        res = await runQuery(false);
        if (res?.error) throw res.error;
      }

      const nextPins = normalizeRowsToPins(res.data, { latKey: latCol, lngKey: lngCol, cntKey: cntCol });
      const nextFinal = nextPins.length ? nextPins : normalizeRowsToPins(res.data, {});

      log("fetched pins:", src.table, "rows:", res.data?.length || 0, "pins:", nextFinal.length);

      // auto-fallback to another table if empty
      if (!nextFinal.length) {
        const fallback = await discoverPinSource();
        if (fallback && fallback.table !== src.table) {
          // Cleanup current attempt before retry (prevents stuck Loading)
          fetchingRef.current = false;
          if (loadingDelayRef.current) {
            clearTimeout(loadingDelayRef.current);
            loadingDelayRef.current = null;
          }
          setPinsLoading(false);
          return fetchPinsForFocusedArea(true);
        }
      }

      setServerPins(nextFinal);
    } catch (e) {
      log("fetch pins failed:", e?.message || e);
      setServerPinsError(true);
      setServerPins([]); // will fall back to `pins` after init if needed
    } finally {
      fetchingRef.current = false;
      if (loadingDelayRef.current) {
        clearTimeout(loadingDelayRef.current);
        loadingDelayRef.current = null;
      }
      setPinsLoading(false);
      if (!initialFetchDoneRef.current) {
        initialFetchDoneRef.current = true;
        setInitialServerPinsReady(true);
      }
    }
  };

  const scheduleFetchPins = (force = false) => {
    if (!apiBaseClean && !sb) return;
    if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
    fetchTimerRef.current = setTimeout(
      () =>
        apiBaseClean
          ? fetchAreaPinsFromBackend(force)
          : fetchPinsForFocusedArea(force),
      120
    );
  };

  // Fetch pins for the currently focused area from the analytics backend
  // (`/api/public/visits/markers`). This is the live path used on every
  // zoom / pan once the camera settles: it sends the visible lat/lng window
  // plus a city-only public resolution. Zoom controls the viewport, never
  // geographic precision: every city remains exactly one aggregate pin.
  // The result refreshes the focused subset while preserving the complete
  // city projection loaded for the same time window.
  const fetchAreaPinsFromBackend = async (force = false) => {
    if (!apiBaseClean) return;

    const { lat, lng, altitude } = getCurrentPOV();
    const zoomBucket = computeLevelFromAltitude(altitude);
    const delta = computeDeltaDeg(zoomBucket);
    const haveWorld = backendWorldAtRef.current !== 0;
    const worldComplete = haveWorld && backendWorldCompleteRef.current;

    // A complete world list already holds every metro in any closer view, so panning and
    // zooming need no request: the pins on screen are right. It is only refreshed now and then.
    const plan = pinRequestFor({
      haveWorld,
      worldComplete,
      worldAgeMs: Date.now() - backendWorldAtRef.current,
      force,
      zoomBucket,
    });
    if (plan === "none") return;
    const isWorld = plan === "world";

    // The world view is the complete city projection; closer views use a bbox.
    // Omitting the world bbox also avoids rejecting an all-time
    // request whose calculated square-degree area exceeds the API guardrail.
    const key = isWorld
      ? `api|city|world|${windowParam}|${backendWorldAtRef.current}`
      : `api|city|${zoomBucket}|${Math.round(lat * 10) / 10}|${Math.round(lng * 10) / 10}|${windowParam}`;
    if (!force && key === lastFetchKeyRef.current &&
        (!isWorld || fetchingRef.current || Date.now() - backendWorldAtRef.current < WORLD_REFRESH_MS)) return;
    lastFetchKeyRef.current = key;

    backendAbortRef.current?.abort();
    const controller = new AbortController();
    backendAbortRef.current = controller;

    // Pins already on screen stay there while new ones load; never cover them.
    if (loadingDelayRef.current) clearTimeout(loadingDelayRef.current);
    loadingDelayRef.current = haveWorld ? null : setTimeout(() => setPinsLoading(true), LOADING_DELAY_MS);
    setServerPinsError(false);
    fetchingRef.current = true;

    const latMin = clamp(lat - delta, -89.9, 89.9);
    const latMax = clamp(lat + delta, -89.9, 89.9);
    // Preserve the antimeridian wrap so the backend knows to split the
    // predicate. normalizeLng keeps each edge in [-180, 180]; if the camera
    // straddles ±180 we end up with lngMin > lngMax, which the server
    // interprets as `lng >= lngMin OR lng <= lngMax`.
    const lngMin = normalizeLng(lng - delta);
    const lngMax = normalizeLng(lng + delta);
    try {
      if (isWorld) {
        const result = await loadWorld(apiBaseClean, windowParam);
        // The underlying world request can be shared with the parent dashboard.
        if (controller.signal.aborted) return;
        backendWorldCompleteRef.current = result.complete;
        backendWorldAtRef.current = result.loaded;
        backendWorldPinsRef.current = result.pins;
        setServerPins(current => samePins(current, result.pins) ? current : result.pins);
        // A slow first load may have completed after the camera already moved.
        if (!result.complete && computeLevelFromAltitude(getCurrentPOV().altitude) !== "world") {
          scheduleFetchPins();
        }
      } else {
        const params = new URLSearchParams({
          window: windowParam, projection: "metro50", level: "METRO", limit: String(MARKER_LIMIT),
          latMin, latMax, lngMin, lngMax,
        });
        const res = await fetch(`${apiBaseClean}/visits/markers?${params}`, { signal: controller.signal });
        if (!res.ok) throw new Error("markers " + res.status);
        const result = projectMarkers(await res.json());
        if (controller.signal.aborted) return;
        const merged = mergePinProjections(backendWorldPinsRef.current, result.pins);
        setServerPins(current => samePins(current, merged) ? current : merged);
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      lastFetchKeyRef.current = "";
      log("backend area fetch failed:", e?.message || e);
      // A transient viewport failure must not blank the globe. Preserve the
      // last confirmed projection and use caller-provided pins only when the
      // backend has never produced a usable baseline.
      setServerPinsError(backendWorldPinsRef.current.length === 0);
    } finally {
      if (!controller.signal.aborted) {
        fetchingRef.current = false;
        if (loadingDelayRef.current) {
          clearTimeout(loadingDelayRef.current);
          loadingDelayRef.current = null;
        }
        setPinsLoading(false);
        if (!initialFetchDoneRef.current) {
          initialFetchDoneRef.current = true;
          setInitialServerPinsReady(true);
        }
      }
    }
  };

  // Discover source + initial fetch
  useEffect(() => {
    let mounted = true;
    (async () => {
      if (apiBaseClean) {
        backendWorldPinsRef.current = [];
        backendWorldCompleteRef.current = false;
        backendWorldAtRef.current = 0;
        lastFetchKeyRef.current = "";
        lastFocusKeyRef.current = "";
        initialFetchDoneRef.current = false;
        setInitialServerPinsReady(false);
        setPinsLoading(false);
        setServerPins(NO_ITEMS);
        fetchAreaPinsFromBackend(true);
        return;
      }
      if (!sb) return;
      await discoverPinSource();
      if (!mounted) return;

      // Wait for Globe ref to be ready so POV is reliable (reduces “wrong init location”)
      let tries = 0;
      const tick = () => {
        if (!mounted) return;
        const g = globeRef.current;
        if (g && typeof g.pointOfView === "function") {
          fetchWorldBootstrapPins();
          return;
        }
        if (tries++ < 30) setTimeout(tick, 50);
        else fetchWorldBootstrapPins();
      };
      tick();
    })();

    return () => {
      mounted = false;
      if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
      if (loadingDelayRef.current) clearTimeout(loadingDelayRef.current);
      backendAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseClean, sb, windowParam]);

  /* ------------------ layout / controls ------------------ */

  // Lift the existing globe into the top layer, including live flags and messages.
  // Keep the canvas mounted so changing the viewport never resets the camera.
  useEffect(() => {
    if (!expanded) return;
    const el = containerRef.current.closest(".live-globe") || containerRef.current;
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    el.classList.add("globe-expanded");
    if (el.showPopover) {
      el.setAttribute("popover", "manual");
      el.showPopover();
    }
    const escape = event => { if (event.key === "Escape") setExpanded(false); };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (el.showPopover) {
        if (el.matches(":popover-open")) el.hidePopover();
        el.removeAttribute("popover");
      }
      el.classList.remove("globe-expanded");
      document.documentElement.style.overflow = previous;
    };
  }, [expanded]);

  // ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };

    update();

    let ro;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => update());
      ro.observe(el);
    } else {
      window.addEventListener("resize", update);
    }

    return () => {
      if (ro) ro.disconnect();
      else window.removeEventListener("resize", update);
    };
  }, []);


  const getCamera = (g) => {
    try {
      if (g && typeof g.camera === "function") return g.camera();
    } catch {}
    return null;
  };

  const getControls = (g) => {
    try {
      if (g && typeof g.controls === "function") return g.controls();
    } catch {}
    return null;
  };

  // Keep the close-up tiles in step with the camera and apply the zoom limit
  // they allow. Throttled: OrbitControls reports every frame while moving.
  const syncTileLayer = (force = false) => {
    const layer = tileLayerRef.current;
    const g = globeRef.current;
    if (!layer || !g) return;

    const now = performance.now();
    if (!force && now - lastTileSyncRef.current < TILE_SYNC_MS) {
      if (!tileSyncTimerRef.current) {
        tileSyncTimerRef.current = setTimeout(() => {
          tileSyncTimerRef.current = null;
          syncTileLayer(true);
        }, TILE_SYNC_MS - (now - lastTileSyncRef.current));
      }
      return;
    }
    clearTimeout(tileSyncTimerRef.current);
    tileSyncTimerRef.current = null;
    lastTileSyncRef.current = now;

    const camera = getCamera(g);
    let canvas = null;
    try {
      canvas = typeof g.renderer === "function" ? g.renderer()?.domElement : null;
    } catch {}
    if (!camera || !canvas) return;

    // three-globe's own globe mesh (in the group tagged "globe") carries the base texture once loaded.
    let baseTexture = baseTextureRef.current;
    if (!baseTexture) {
      try {
        g.scene().traverse((obj) => {
          if (baseTexture || obj.__globeObjType !== "globe") return;
          baseTexture = obj.children.find((child) => child.isMesh && child.material?.map?.image)?.material.map || null;
        });
      } catch {}
      baseTextureRef.current = baseTexture;
    }

    const pov = getCurrentPOV();
    const next = layer.sync({
      camera,
      zoomInProgress: motionRef.current?.zooming,
      altitude: pov.altitude,
      latitude: pov.lat,
      viewportHeight: canvas.height,
      // Tiles take their colours from the base texture, so they never change the globe's look.
      baseTexture,
    });

    motionRef.current?.setImageryFloor(next.minAltitude);
    setAreaView(showsApproximateAreas(pov.altitude, camera.fov, canvas.clientHeight));
    setHdCredit(Boolean(next.credit));
    setRingAltitude(ringAltitudeFor(pov.altitude));

  };

  // The animation listeners stay mounted when the time range changes, but
  // must always schedule a read for the latest window.
  useEffect(() => {
    currentFetch.current = () => {
      if (!userInteractedRef.current || (!sb && !apiBaseClean)) return;
      if (apiBaseClean && backendWorldCompleteRef.current &&
          Date.now() - backendWorldAtRef.current < WORLD_REFRESH_MS) return;
      const pov = getCurrentPOV();
      const key = [computeLevelFromAltitude(pov.altitude), Math.round(pov.lat), Math.round(pov.lng)].join("|");
      if (key === lastFocusKeyRef.current && fetchingRef.current) return;
      lastFocusKeyRef.current = key;
      scheduleFetchPins();
    };
  });

  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const scene = globe.scene();
    const layer = createPinLayer(pinCanvasRef.current, GLOBE_RADIUS);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const after = scene.onAfterRender;
    scene.onAfterRender = function (...args) {
      after?.apply(this, args);
      if (Number.isFinite(globeReadyAtRef.current)) layer.draw(globe.camera(), reduced.matches);
    };
    layerRef.current = layer;
    const motion = bindGlobeMotion(globe, {
      onInteract: () => { userInteractedRef.current = true; },
      onMove: auto => {
        // World-view auto rotation needs neither viewport reads nor a tile traversal.
        if (!auto || tileLayerRef.current?.active) syncTileLayer();
        if (!auto) currentFetch.current?.();
      },
      onSettle: () => {
        syncTileLayer(true);
        currentFetch.current?.();
      },
    });
    motionRef.current = motion;
    return () => {
      scene.onAfterRender = after;
      layerRef.current = null;
      motion.dispose();
      motionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { layerRef.current?.setPins(normalizedPins, windowParam); }, [normalizedPins, windowParam]);
  useEffect(() => {
    layerRef.current?.resize(size.w, size.h);
    motionRef.current?.resize(size.w, size.h);
  }, [size]);
  const pinsReady = !apiBaseClean || normalizedPins.length > 0 || initialServerPinsReady;
  useEffect(() => {
    if (ready && pinsReady) motionRef.current?.ready();
  }, [ready, pinsReady]);
  useEffect(() => {
    if (ready) syncTileLayer(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);


  // Close-up imagery: a tile shell above the base texture that switches on as
  // the camera zooms in (src/lib/globeTileLayer.mjs).
  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let tries = 0;

    const create = () => {
      if (cancelled) return;
      const g = globeRef.current;
      let scene = null;
      let renderer = null;
      try {
        scene = typeof g?.scene === "function" ? g.scene() : null;
        renderer = typeof g?.renderer === "function" ? g.renderer() : null;
      } catch {}
      if (!scene || !renderer) {
        if (tries++ < 50) timer = setTimeout(create, 80);
        return;
      }
      try {
        tileLayerRef.current = createGlobeTileLayer({
          scene,
          renderer,
          baseTextureWidth: globeTexture.width,
          onAvailable: () => { if (!cancelled) syncTileLayer(); },
        });
      } catch (e) {
        // Without tiles the globe keeps its base texture and today's zoom limit.
        log("tile layer unavailable:", e?.message || e);
        tileLayerRef.current = null;
      }
      syncTileLayer(true);
      scheduleDetailedTexture();
    };

    // three-globe's own globe mesh and its texture, once that has loaded.
    const findGlobeMesh = () => {
      let mesh = null;
      try {
        globeRef.current?.scene().traverse((obj) => {
          if (mesh || obj.__globeObjType !== "globe") return;
          mesh = obj.children.find((child) => child.isMesh && child.material?.map?.image) || null;
        });
      } catch {}
      return mesh;
    };

    // Swap in the 8K base texture on capable desktops. Waits for the first texture: three-globe would
    // otherwise put it back when it finishes loading.
    let upgradeTimer = null;
    let idleHandle = null;
    const scheduleDetailedTexture = () => {
      if (globeTexture.width >= DETAILED_GLOBE_TEXTURE.width || typeof window === "undefined") return;
      let renderer = null;
      try {
        renderer = globeRef.current?.renderer();
      } catch {}
      const connection = navigator.connection || {};
      const wanted = wantsDetailedTexture({
        maxTextureSize: renderer?.capabilities?.maxTextureSize || 0,
        devicePixelRatio: window.devicePixelRatio || 1,
        viewportWidth: window.innerWidth,
        finePointer: Boolean(window.matchMedia?.("(pointer: fine)")?.matches),
        deviceMemory: Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null,
        saveData: Boolean(connection.saveData),
        effectiveType: connection.effectiveType || "",
      });
      if (!wanted) return;

      const upgrade = () => {
        idleHandle = null;
        if (cancelled) return;
        if (motionRef.current?.zooming) {
          upgradeTimer = setTimeout(upgrade, 400);
          return;
        }
        loadBaseTexture(DETAILED_GLOBE_TEXTURE.url, renderer).then((texture) => {
          const mesh = findGlobeMesh();
          if (cancelled || !texture || !mesh) {
            texture?.dispose();
            return;
          }
          const previous = mesh.material.map;
          mesh.material.map = texture;
          mesh.material.needsUpdate = true;
          if (previous && previous !== texture) previous.dispose();
          baseTextureRef.current = texture;
          tileLayerRef.current?.setBaseTextureWidth(DETAILED_GLOBE_TEXTURE.width);
          syncTileLayer(true);
        });
      };
      const waitForFirstTexture = () => {
        upgradeTimer = null;
        if (cancelled) return;
        if (!findGlobeMesh()) {
          upgradeTimer = setTimeout(waitForFirstTexture, 500);
          return;
        }
        upgradeTimer = setTimeout(() => {
          upgradeTimer = null;
          if (typeof window.requestIdleCallback === "function") {
            idleHandle = window.requestIdleCallback(upgrade, { timeout: 4000 });
          } else {
            upgrade();
          }
        }, DETAILED_TEXTURE_DELAY_MS);
      };
      waitForFirstTexture();
    };
    create();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (upgradeTimer) clearTimeout(upgradeTimer);
      if (idleHandle !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleHandle);
      if (tileSyncTimerRef.current) {
        clearTimeout(tileSyncTimerRef.current);
        tileSyncTimerRef.current = null;
      }
      tileLayerRef.current?.dispose();
      tileLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new canvas size changes how much detail the view needs.
  useEffect(() => {
    syncTileLayer(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size]);




  const flagElement = (d) => {
    const key = `flag|${d.id}`;
    const cached = elCacheRef.current.get(key);
    if (cached) return cached;
    const wrap = document.createElement("div");
    wrap.style.position = "relative";
    wrap.style.width = "0";
    wrap.style.height = "0";
    const place = [d.city, d.country].filter(Boolean).join(", ");
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "globe-flag";
    pin.textContent = d.emoji;
    pin.setAttribute("aria-label", d.message ? `${d.emoji} ${d.message}` : `${d.emoji} flag${place ? ` from ${place}` : ""}`);
    pin.title = [d.message, place].filter(Boolean).join(" — ");
    Object.assign(pin.style, {
      position: "absolute", left: "0", bottom: "0", transform: "translateX(-50%)",
      font: "16px/1 system-ui, 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif",
      padding: "2px 3px", border: "0", borderRadius: "8px", background: "rgba(255,255,255,0.0)",
      cursor: "pointer", pointerEvents: "auto", filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.35))",
      height: "auto", lineHeight: "1", margin: "0", boxShadow: "none",
    });
    if (d.message) {
      const note = document.createElement("div");
      note.textContent = d.message;
      Object.assign(note.style, {
        position: "absolute", left: "50%", bottom: "26px", transform: "translateX(-50%)",
        maxWidth: "180px", width: "max-content", padding: "5px 8px", borderRadius: "8px",
        background: "rgba(15,23,42,0.88)", color: "#fff", font: "12px/1.35 system-ui, sans-serif",
        display: "none", pointerEvents: "none", whiteSpace: "normal", textAlign: "center",
      });
      wrap.appendChild(note);
      pin.addEventListener("click", (event) => {
        event.stopPropagation();
        note.style.display = note.style.display === "none" ? "block" : "none";
      });
    }
    wrap.appendChild(pin);
    elCacheRef.current.set(key, wrap);
    return wrap;
  };


  const flagItems = useMemo(() => (Array.isArray(flags) ? flags : [])
    .filter((f) => f && Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng)) && f.id != null)
    .slice(0, 300)
    .map((f) => ({ ...f, lat: Number(f.lat), lng: Number(f.lng), kind: "flag" })), [flags]);

  // Arrivals ripple out from their city; people already here glow softly.
  const ringItems = useMemo(() => [
    ...(Array.isArray(pulses) ? pulses : []).map((p) => ({ ...p, kind: p.self ? "self" : "pulse" })),
    ...(Array.isArray(peers) ? peers : []).slice(0, 200).map((p, i) => ({ ...p, id: `peer-${i}`, kind: "peer" })),
  ], [pulses, peers]);
  const ringColor = (d) => {
    const rgb = d.kind === "peer" ? "56,189,248" : d.kind === "self" ? "250,204,21" : "249,115,22";
    return (t) => `rgba(${rgb},${Math.max(0, 1 - t)})`;
  };

  useEffect(() => {
    if (!flyTo) return;
    const lifecycle = flightLifecycleRef.current;
    const generation = ++lifecycle.generation;
    lifecycle.request = flyTo;
    const lat = Number(flyTo.lat); const lng = Number(flyTo.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    let timer;
    let finished = false;
    const deadline = Date.now() + 5000;
    const complete = error => {
      if (finished) return;
      finished = true;
      flyTo.onComplete?.(error);
    };
    const move = () => {
      if (flyTo.isActive && !flyTo.isActive()) { complete(new Error("Globe action expired.")); return; }
      const g = globeRef.current;
      const controls = getControls(g);
      if (!g?.pointOfView || !controls || Date.now() < globeReadyAtRef.current) {
        if (Date.now() >= deadline) { complete(new Error("The globe is not ready. Please try again.")); return; }
        timer = setTimeout(move, 100);
        return;
      }
      userInteractedRef.current = true;
      const altitude = Math.min(getCurrentPOV().altitude || 2.2, 1.9);
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1100;
      motionRef.current?.fly({ lat, lng, altitude }, duration);
      timer = setTimeout(() => {
        const position = getCurrentPOV();
        const longitudeGap = Math.abs(((position.lng - lng + 540) % 360) - 180);
        complete(Math.abs(position.lat - lat) < 1 && longitudeGap < 1 ? null : new Error("Globe movement was interrupted."));
      }, duration + 100);
    };
    move();
    return () => {
      clearTimeout(timer);
      // Strict Mode restarts this effect synchronously with the same request.
      queueMicrotask(() => {
        if (lifecycle.generation === generation || lifecycle.request !== flyTo) complete(new Error("Globe movement cancelled."));
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyTo?.key]);

  // prevent cache growing forever
  useEffect(() => {
    const keep = new Set(flagItems.map(f => "flag|" + f.id));
    for (const key of elCacheRef.current.keys()) {
      if (!keep.has(key)) elCacheRef.current.delete(key);
    }
  }, [flagItems]);

  useEffect(() => {
    return () => {
      if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
      if (loadingDelayRef.current) clearTimeout(loadingDelayRef.current);
      backendAbortRef.current?.abort();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`globe-surface${size.w < 540 ? " narrow" : ""}${size.w < 306 ? " tiny" : ""}`}
      style={{
        width: "100%",
        height: "100%",
        position: "relative",
        overflow: "hidden",
        touchAction: "none",
        cursor: picking ? "crosshair" : undefined,
      }}
    >
      {pinsLoading && !normalizedPins.length && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 5,
            padding: "6px 10px",
            borderRadius: 10,
            background: "rgba(0,0,0,0.35)",
            color: "rgba(255,255,255,0.9)",
            fontSize: 12,
            pointerEvents: "none",
            backdropFilter: "blur(6px)",
            WebkitBackdropFilter: "blur(6px)",
          }}
        >
          Loading…
        </div>
      )}

      <GlobeLib
        ref={globeRef}
        animateIn={false}
        onGlobeReady={() => { globeReadyAtRef.current = Date.now(); setReady(true); }}
        width={size.w}
        height={size.h}
        backgroundColor="rgba(0,0,0,0)"
        globeImageUrl={globeTexture.url}
        htmlElementsData={flagItems}
        htmlLat="lat"
        htmlLng="lng"
        htmlElement={flagElement}
        htmlTransitionDuration={0}
        ringsData={areaView ? NO_ITEMS : ringItems}
        ringLat={(d) => d.lat}
        ringLng={(d) => d.lng}
        ringColor={ringColor}
        ringMaxRadius={(d) => (d.kind === "peer" ? 2.2 : 6)}
        ringPropagationSpeed={(d) => (d.kind === "peer" ? 1.2 : 3)}
        ringRepeatPeriod={(d) => (d.kind === "peer" ? 2400 : 900)}
        ringAltitude={ringAltitude}
        onGlobeClick={picking && onPickLocation ? ({ lat, lng }) => onPickLocation({ lat, lng }) : undefined}
      />

      <canvas ref={pinCanvasRef} className="pin-layer" aria-hidden="true" />
      <div className="globe-controls" role="group" aria-label="Globe controls">
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => motionRef.current?.zoom(0.64)}>
          <Plus size={18} />
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => motionRef.current?.zoom(1 / 0.64)}>
          <Minus size={18} />
        </button>
        <button type="button" aria-label="Reset globe view" title="Reset globe view" onClick={() => motionRef.current?.reset()}>
          <RotateCcw size={16} />
        </button>
        <button type="button" aria-label={expanded ? "Exit expanded view" : "Expand globe"}
          title={expanded ? "Exit expanded view" : "Expand globe"} onClick={() => setExpanded(v => !v)}>
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      </div>
      <style jsx>{`
        .globe-surface { min-width: 0; min-height: 0; }
        :global(.globe-expanded) {
          position: fixed !important; inset: 0; width: 100vw !important; height: 100vh !important;
          height: 100dvh !important; padding: 0; margin: 0; border: 0; z-index: 100000;
          background: #101f31; color: white; overflow: hidden;
        }
        .pin-layer { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
        .globe-controls {
          display: flex; flex-direction: column; position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
          border-radius: 8px; background: rgba(12,23,38,.84); color: white; border: 1px solid rgba(255,255,255,.22);
          box-shadow: 0 2px 8px rgba(0,0,0,.18); z-index: 4;
        }
        .globe-controls button {
          display: grid; place-items: center; width: 36px; height: 36px; min-width: 0; min-height: 0;
          margin: 0; padding: 0; border: 0; border-radius: 6px; background: transparent; color: white;
          box-shadow: none; cursor: pointer; touch-action: manipulation; transition: background .14s;
        }
        .globe-controls button::before, .globe-controls button::after { content: none; }
        .globe-controls button:hover, .globe-controls button:focus-visible { background: #334960; color: white; }
        .globe-controls button:focus-visible { outline: 2px solid #a7eada; }
        @media (pointer: coarse) { .globe-controls button { width: 44px; height: 44px; } }
        .narrow .globe-controls {
          flex-direction: row; top: auto; bottom: max(10px, env(safe-area-inset-bottom)); transform: none;
        }
        .narrow .globe-credit { bottom: calc(60px + env(safe-area-inset-bottom)) !important; max-width: calc(100% - 16px) !important; }
        .tiny .globe-controls { bottom: 50px; }
        .tiny .globe-credit { bottom: 105px !important; }
      `}</style>

      {hdCredit && (
        <div
          className="globe-credit"
          style={{
            position: "absolute",
            right: 8,
            bottom: 6,
            zIndex: 6,
            // Clear of the "Plant a flag" button in the bottom-left corner.
            maxWidth: "min(calc(100% - 150px), 420px)",
            padding: "3px 8px",
            borderRadius: 6,
            background: "rgba(0,0,0,0.5)",
            color: "rgba(255,255,255,0.88)",
            fontSize: 10,
            lineHeight: 1.4,
            textAlign: "right",
          }}
        >
          <a href={GLOBE_HD_CREDIT.href} target="_blank" rel="noopener noreferrer" style={CREDIT_LINK}>{GLOBE_HD_CREDIT.name}</a>
          {" by "}
          <a href={GLOBE_HD_CREDIT.byHref} target="_blank" rel="noopener noreferrer" style={CREDIT_LINK}>{GLOBE_HD_CREDIT.by}</a>
          {` (${GLOBE_HD_CREDIT.note}) · `}
          <a href={GLOBE_HD_CREDIT.licenseHref} target="_blank" rel="noopener noreferrer license" style={CREDIT_LINK}>{GLOBE_HD_CREDIT.license}</a>
        </div>
      )}
    </div>
  );
};

export default RotatingGlobe;
