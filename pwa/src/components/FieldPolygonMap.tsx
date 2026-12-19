import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

interface Props {
  onPolygonChange: (geojson: any | null, acres: number) => void;
}

function computeAcres(latlngs: L.LatLng[]): number {
  if (latlngs.length < 3) return 0;
  const meanLat = latlngs.reduce((s, p) => s + p.lat, 0) / latlngs.length;
  const mPerDegLat = 111132.92 - 559.82 * Math.cos((2 * meanLat * Math.PI) / 180);
  const mPerDegLng = 111412.84 * Math.cos((meanLat * Math.PI) / 180);
  const pts = latlngs.map((p) => [p.lng * mPerDegLng, p.lat * mPerDegLat]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.round((Math.abs(area) / 2 / 4046.8564224) * 1000) / 1000;
}

export function FieldPolygonMap({ onPolygonChange }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const [points, setPoints] = useState<L.LatLng[]>([]);
  const [acres, setAcres] = useState<number>(0);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    // Centered on Indore, Madhya Pradesh
    const map = L.map(containerRef.current).setView([22.7196, 75.8577], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => {
      setPoints((prev) => [...prev, e.latlng]);
    });

    mapRef.current = map;
    layerRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const group = layerRef.current;
    if (!group) return;
    group.clearLayers();

    points.forEach((p) => {
      L.circleMarker(p, { radius: 5, color: "#14532d", fillColor: "#22c55e", fillOpacity: 1 }).addTo(group);
    });

    if (points.length >= 3) {
      L.polygon(points, { color: "#14532d", fillColor: "#22c55e", fillOpacity: 0.25 }).addTo(group);
      const area = computeAcres(points);
      setAcres(area);
      const ring = [...points, points[0]].map((p) => [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))]);
      onPolygonChange({ type: "Polygon", coordinates: [ring] }, area);
    } else {
      setAcres(0);
      onPolygonChange(null, 0);
    }
  }, [points, onPolygonChange]);

  const addDemoPlot = () => {
    const c = mapRef.current?.getCenter() || L.latLng(22.7196, 75.8577);
    const d = 0.001; // ~3 acres square
    setPoints([
      L.latLng(c.lat, c.lng),
      L.latLng(c.lat, c.lng + d),
      L.latLng(c.lat + d, c.lng + d),
      L.latLng(c.lat + d, c.lng),
    ]);
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span style={{ fontSize: "0.82rem", color: "#5a6555" }}>
          Tap map corners to trace field polygon ({points.length} pts)
        </span>
        <div className="row">
          <button type="button" className="btn secondary sm" onClick={addDemoPlot}>Demo ~3 acre plot</button>
          <button type="button" className="btn secondary sm" onClick={() => setPoints([])}>Clear</button>
        </div>
      </div>
      <div ref={containerRef} className="map-box" />
      <div style={{ fontWeight: 700, color: "#14532d", fontSize: "0.9rem" }}>
        Measured Area: {acres.toFixed(3)} acres
      </div>
    </div>
  );
}
