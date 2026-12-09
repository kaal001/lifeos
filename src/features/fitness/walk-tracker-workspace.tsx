"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { CircleMarker, Map as LeafletMap, Polyline } from "leaflet";
import {
  AlertTriangle,
  ArrowLeft,
  Clock3,
  Footprints,
  LocateFixed,
  MapPin,
  Pause,
  Play,
  Route as RouteIcon,
  ShieldCheck,
  Square,
  Trash2,
} from "lucide-react";

type WalkStatus = "idle" | "tracking" | "paused";
type TrackPoint = { lat: number; lng: number; accuracy: number; timestamp: number };
type SavedWalk = {
  id: string;
  startedAt: string;
  durationMs: number;
  distanceKm: number;
  averagePace: number | null;
  points: TrackPoint[];
};
type LeafletModule = typeof import("leaflet");

const WALK_STORAGE_KEY = "lifeos-walk-history-v1";
const MAX_ACCEPTED_ACCURACY_METERS = 50;

function haversineMeters(a: TrackPoint, b: TrackPoint) {
  const earthRadius = 6_371_000;
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latDelta = radians(b.lat - a.lat);
  const lngDelta = radians(b.lng - a.lng);
  const firstLat = radians(a.lat);
  const secondLat = radians(b.lat);
  const value =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(firstLat) * Math.cos(secondLat) * Math.sin(lngDelta / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function formatPace(distanceKm: number, durationMs: number) {
  if (distanceKm <= 0.001 || durationMs <= 0) return "—";
  const pace = durationMs / 60_000 / distanceKm;
  if (!Number.isFinite(pace) || pace > 999) return "—";
  const minutes = Math.floor(pace);
  const seconds = Math.round((pace - minutes) * 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatWalkDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Saved walk";
  return date.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function WalkTrackerWorkspace() {
  const [status, setStatus] = useState<WalkStatus>("idle");
  const [gpsStatus, setGpsStatus] = useState("Location has not been requested");
  const [distanceKm, setDistanceKm] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [routePoints, setRoutePoints] = useState<TrackPoint[]>([]);
  const [history, setHistory] = useState<SavedWalk[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const mapElementRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<LeafletModule | null>(null);
  const routeLineRef = useRef<Polyline | null>(null);
  const positionMarkerRef = useRef<CircleMarker | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const routePointsRef = useRef<TrackPoint[]>([]);
  const distanceRef = useRef(0);
  const elapsedBeforeRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const firstPointRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    let createdMap: LeafletMap | null = null;

    void import("leaflet")
      .then((L) => {
        if (disposed || !mapElementRef.current) return;
        leafletRef.current = L;
        const map = L.map(mapElementRef.current, {
          zoomControl: true,
          scrollWheelZoom: false,
        }).setView([23.8103, 90.4125], 12);

        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(map);

        routeLineRef.current = L.polyline([], {
          color: "#3199ef",
          weight: 5,
          opacity: 0.92,
          lineCap: "round",
          lineJoin: "round",
        }).addTo(map);
        mapRef.current = map;
        createdMap = map;
        setMapReady(true);
      })
      .catch((loadError: unknown) => {
        console.error("Could not initialize the walk map:", loadError);
        if (!disposed) setError("The map could not be initialized. Refresh and try again.");
      });

    return () => {
      disposed = true;
      if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      watchIdRef.current = null;
      if (createdMap) createdMap.remove();
      mapRef.current = null;
      routeLineRef.current = null;
      positionMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Defer localStorage hydration until after the effect commits. This avoids
    // a synchronous state update during the effect and preserves SSR safety.
    const restoreTimeout = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(WALK_STORAGE_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const validHistory = parsed.filter((item): item is SavedWalk =>
              Boolean(item) &&
              typeof item.id === "string" &&
              typeof item.startedAt === "string" &&
              typeof item.distanceKm === "number" &&
              typeof item.durationMs === "number" &&
              Array.isArray(item.points),
            ).slice(0, 100);
            setHistory(validHistory);
          }
        }
      } catch (storageError) {
        console.warn("Could not read local walk history:", storageError);
      } finally {
        if (!cancelled) setHistoryLoaded(true);
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(restoreTimeout);
    };
  }, []);

  useEffect(() => {
    if (!historyLoaded) return;
    try {
      window.localStorage.setItem(WALK_STORAGE_KEY, JSON.stringify(history.slice(0, 100)));
    } catch (storageError) {
      console.warn("Could not save local walk history:", storageError);
      // Report the storage failure after this effect has completed.
      window.setTimeout(() => {
        setError("Device storage is full. Delete older walks and try again.");
      }, 0);
    }
  }, [history, historyLoaded]);

  useEffect(() => {
    if (status !== "tracking") return;
    const intervalId = window.setInterval(() => {
      const startedAt = startedAtRef.current;
      if (startedAt !== null) {
        setElapsedMs(elapsedBeforeRef.current + Date.now() - startedAt);
      }
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [status]);

  const stopWatching = useCallback(() => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
    }
    watchIdRef.current = null;
  }, []);

  const updateMapForPoint = useCallback((point: TrackPoint, recenter: boolean) => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map) return;

    const latLng: [number, number] = [point.lat, point.lng];
    if (positionMarkerRef.current) {
      positionMarkerRef.current.setLatLng(latLng);
    } else {
      positionMarkerRef.current = L.circleMarker(latLng, {
        radius: 8,
        color: "#ffffff",
        weight: 3,
        fillColor: "#168be5",
        fillOpacity: 1,
      }).addTo(map);
    }

    routeLineRef.current?.setLatLngs(routePointsRef.current.map((item): [number, number] => [item.lat, item.lng]));
    if (recenter) map.setView(latLng, 17, { animate: true });
  }, []);

  const beginTracking = useCallback((resume: boolean) => {
    if (!navigator.geolocation) {
      setError("This browser does not support GPS location tracking.");
      setGpsStatus("Geolocation unavailable");
      return;
    }

    setError(null);
    if (!resume) {
      routePointsRef.current = [];
      distanceRef.current = 0;
      elapsedBeforeRef.current = 0;
      setRoutePoints([]);
      setDistanceKm(0);
      setElapsedMs(0);
      sessionStartedAtRef.current = Date.now();
      firstPointRef.current = false;
      routeLineRef.current?.setLatLngs([]);
      if (positionMarkerRef.current) {
        positionMarkerRef.current.remove();
        positionMarkerRef.current = null;
      }
    }

    startedAtRef.current = Date.now();
    setGpsStatus("Requesting a high-accuracy GPS fix…");
    setStatus("tracking");
    stopWatching();

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const point: TrackPoint = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          timestamp: position.timestamp || Date.now(),
        };

        if (point.accuracy > MAX_ACCEPTED_ACCURACY_METERS) {
          setGpsStatus(`GPS signal is weak (±${Math.round(point.accuracy)} m). Waiting for a better fix…`);
          return;
        }

        const previous = routePointsRef.current[routePointsRef.current.length - 1];
        let shouldAppend = true;
        if (previous) {
          const segmentMeters = haversineMeters(previous, point);
          const seconds = Math.max(0.1, (point.timestamp - previous.timestamp) / 1000);

          // Reject implausible GPS jumps and tiny stationary-position noise.
          if (segmentMeters > 150 && seconds < 5) {
            setGpsStatus("Filtering an inaccurate GPS jump…");
            return;
          }
          if (segmentMeters < 2.2) shouldAppend = false;
          if (shouldAppend) distanceRef.current += segmentMeters / 1000;
        }

        if (shouldAppend) {
          routePointsRef.current = [...routePointsRef.current, point];
          setRoutePoints(routePointsRef.current);
          setDistanceKm(distanceRef.current);
        }

        const shouldCenter = !firstPointRef.current;
        firstPointRef.current = true;
        updateMapForPoint(point, shouldCenter);
        setGpsStatus(`GPS locked · ±${Math.round(point.accuracy)} m`);
      },
      (locationError) => {
        const messages: Record<number, string> = {
          1: "Location permission was denied. Allow location access in your browser settings and try again.",
          2: "Your current location could not be determined. Move to an area with a clearer GPS signal.",
          3: "The GPS request timed out. Try again in an area with a clearer signal.",
        };
        setError(messages[locationError.code] ?? "GPS could not be accessed.");
        setGpsStatus("Location unavailable");
        stopWatching();
        const startedAt = startedAtRef.current;
        if (startedAt !== null) elapsedBeforeRef.current += Date.now() - startedAt;
        startedAtRef.current = null;
        setElapsedMs(elapsedBeforeRef.current);
        setStatus(routePointsRef.current.length > 0 ? "paused" : "idle");
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 20_000,
      },
    );
  }, [stopWatching, updateMapForPoint]);

  function pauseWalk() {
    const startedAt = startedAtRef.current;
    if (startedAt !== null) elapsedBeforeRef.current += Date.now() - startedAt;
    startedAtRef.current = null;
    setElapsedMs(elapsedBeforeRef.current);
    stopWatching();
    setStatus("paused");
    setGpsStatus("Paused · GPS is no longer being sampled");
  }

  function finishWalk() {
    const startedAt = startedAtRef.current;
    const durationMs = elapsedBeforeRef.current + (startedAt === null ? 0 : Date.now() - startedAt);
    startedAtRef.current = null;
    elapsedBeforeRef.current = durationMs;
    setElapsedMs(durationMs);
    stopWatching();
    setStatus("idle");

    const points = routePointsRef.current;
    if (points.length === 0) {
      setError("No valid GPS points were recorded, so this walk was not saved.");
      setGpsStatus("No route recorded");
      return;
    }

    const distance = distanceRef.current;
    const record: SavedWalk = {
      id: typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      startedAt: new Date(sessionStartedAtRef.current ?? Date.now() - durationMs).toISOString(),
      durationMs,
      distanceKm: distance,
      averagePace: distance > 0.001 ? durationMs / 60_000 / distance : null,
      points,
    };

    setHistory((current) => [record, ...current].slice(0, 100));
    setGpsStatus("Walk saved on this device");
    setError(null);
  }

  function discardWalk() {
    stopWatching();
    startedAtRef.current = null;
    elapsedBeforeRef.current = 0;
    distanceRef.current = 0;
    routePointsRef.current = [];
    sessionStartedAtRef.current = null;
    firstPointRef.current = false;
    setStatus("idle");
    setDistanceKm(0);
    setElapsedMs(0);
    setRoutePoints([]);
    setError(null);
    setGpsStatus("Walk discarded");
    routeLineRef.current?.setLatLngs([]);
    if (positionMarkerRef.current) {
      positionMarkerRef.current.remove();
      positionMarkerRef.current = null;
    }
  }

  function recenterMap() {
    const last = routePointsRef.current[routePointsRef.current.length - 1];
    if (last) mapRef.current?.setView([last.lat, last.lng], 17, { animate: true });
  }

  function deleteWalk(id: string) {
    setHistory((current) => current.filter((walk) => walk.id !== id));
  }

  const pace = formatPace(distanceKm, elapsedMs);
  const liveClass = status === "tracking" ? "is-live" : status === "paused" ? "is-paused" : "";

  return (
    <section className="walk-workspace">
      <header className="walk-header">
        <div>
          <Link className="walk-back-link" href="/fitness">
            <ArrowLeft size={15} /> Back to Fitness
          </Link>
          <div className="panel-kicker" style={{ marginTop: 17 }}>YOUR OUTDOOR ACTIVITY</div>
          <h1>Walk Tracker</h1>
          <p>Track your outdoor walk with your device GPS, follow your route and save sessions privately on this device.</p>
        </div>
        <div className="walk-status-row" role="status" aria-live="polite">
          <span className={`walk-status-dot ${liveClass}`} />
          <span>{status === "tracking" ? "Tracking live" : status === "paused" ? "Session paused" : "Ready to walk"}</span>
        </div>
      </header>

      <div className="walk-metrics" aria-label="Current walk statistics">
        <article className="walk-metric">
          <span className="walk-metric-label">Distance</span>
          <strong className="walk-metric-value">{distanceKm.toFixed(2)} <span className="walk-metric-unit">km</span></strong>
        </article>
        <article className="walk-metric">
          <span className="walk-metric-label">Duration</span>
          <strong className="walk-metric-value">{formatDuration(elapsedMs)}</strong>
        </article>
        <article className="walk-metric">
          <span className="walk-metric-label">Average pace</span>
          <strong className="walk-metric-value">{pace}</strong>
          <span className="walk-metric-unit">min / km</span>
        </article>
      </div>

      <div className="walk-main-grid">
        <section className="walk-map-card">
          <div className="walk-map-heading">
            <strong><MapPin size={15} style={{ verticalAlign: "-3px", marginRight: 6 }} /> Live route map</strong>
            <span className="walk-history-total">{routePoints.length} GPS points</span>
          </div>
          <div className="walk-map-wrap">
            <div className="walk-map" ref={mapElementRef} aria-label="OpenStreetMap showing your walking route" />
            {(!mapReady || routePoints.length === 0) && (
              <div className="walk-map-placeholder">
                <RouteIcon size={27} />
                <strong>{mapReady ? "Your route will appear here" : "Loading map…"}</strong>
                <span>{mapReady ? "Press Start Walk and allow location access to begin tracking." : "Preparing OpenStreetMap."}</span>
              </div>
            )}
            <button className="walk-map-recenter" type="button" onClick={recenterMap} disabled={routePoints.length === 0} aria-label="Recenter map" title="Recenter map">
              <LocateFixed size={17} />
            </button>
          </div>
        </section>

        <aside className="walk-control-card">
          <div className="walk-card-heading">
            <h2>Session controls</h2>
            <Footprints size={19} color="var(--accent)" />
          </div>
          <div className="walk-status-row">
            <span className={`walk-status-dot ${liveClass}`} />
            <span>{gpsStatus}</span>
          </div>
          {error && <p className="walk-error" role="alert">{error}</p>}
          <div className="walk-control-buttons">
            {status === "idle" ? (
              <button className="walk-action walk-action-start" type="button" onClick={() => beginTracking(false)}>
                <Play size={15} /> Start Walk
              </button>
            ) : status === "paused" ? (
              <button className="walk-action walk-action-start" type="button" onClick={() => beginTracking(true)}>
                <Play size={15} /> Resume
              </button>
            ) : (
              <button className="walk-action walk-action-pause" type="button" onClick={pauseWalk}>
                <Pause size={15} /> Pause
              </button>
            )}
            <button className="walk-action walk-action-finish" type="button" onClick={finishWalk} disabled={status === "idle"}>
              <Square size={14} /> Finish
            </button>
            <button className="walk-action" type="button" onClick={discardWalk} disabled={status === "idle" && routePoints.length === 0 && elapsedMs === 0}>
              <Trash2 size={14} /> Discard
            </button>
          </div>
          <div className="walk-gps-note">
            <ShieldCheck size={16} />
            <span>GPS is only requested after you press Start. Routes stay in this browser&apos;s local storage and are not uploaded to Supabase.</span>
          </div>
          <div className="walk-gps-note">
            <AlertTriangle size={16} />
            <span>Browser GPS may pause when you switch apps, close this page or lock your phone. Keep this page open during a walk.</span>
          </div>
        </aside>
      </div>

      <section className="walk-history-card">
        <div className="walk-card-heading">
          <h2><Clock3 size={16} style={{ verticalAlign: "-3px", marginRight: 6 }} /> Recent walks</h2>
          <span className="walk-history-total">{history.length} saved on this device</span>
        </div>
        {history.length === 0 ? (
          <div className="walk-empty-history">Your completed walks will appear here.</div>
        ) : (
          <div className="walk-history-list">
            {history.map((walk) => (
              <article className="walk-history-item" key={walk.id}>
                <span className="walk-history-icon"><Footprints size={18} /></span>
                <div className="walk-history-copy">
                  <strong>{walk.distanceKm.toFixed(2)} km · {formatDuration(walk.durationMs)}</strong>
                  <span>{formatWalkDate(walk.startedAt)} · Pace {walk.averagePace === null ? "—" : `${formatPace(walk.distanceKm, walk.durationMs)} min/km`}</span>
                </div>
                <button className="walk-delete-history" type="button" onClick={() => deleteWalk(walk.id)} aria-label={`Delete walk from ${formatWalkDate(walk.startedAt)}`} title="Delete saved walk">
                  <Trash2 size={15} />
                </button>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}
