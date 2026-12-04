import { useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from "react-leaflet";
import { get, media } from "../api";
import type { ViewProps } from "../App";
import { Loading } from "../components/common";
import { navigate } from "../router";

interface PlaceRow {
  id: string;
  name: string;
  kind: string | null;
  location: { latitude: number; longitude: number } | null;
  photos: number;
  city: string | null;
  thumb: string | null;
  visits: number;
}

function FitBounds({ points }: { points: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length) map.fitBounds(points, { padding: [40, 40], maxZoom: 13 });
  }, [map, points]);
  return null;
}

export function PlacesView({ library }: ViewProps) {
  const [places, setPlaces] = useState<PlaceRow[] | null>(null);
  useEffect(() => {
    get<PlaceRow[]>("/api/places", { library }).then(setPlaces);
  }, [library]);
  const pts = useMemo(() => (places ?? []).filter((p) => p.location).map((p) => [p.location!.latitude, p.location!.longitude] as [number, number]), [places]);
  if (!places) return <Loading />;
  const max = Math.max(1, ...places.map((p) => p.photos));
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Places</h1>
          <div className="sub">
            {places.length} places from GPS clusters · named with OpenStreetMap & GeoNames · sized by photos
          </div>
        </div>
      </header>
      <div className="content" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 300px", gap: 16 }}>
        <div className="map">
          <MapContainer center={[30, 120]} zoom={5} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
            <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
            <FitBounds points={pts} />
            {places
              .filter((p) => p.location)
              .map((p) => (
                <CircleMarker
                  key={p.id}
                  center={[p.location!.latitude, p.location!.longitude]}
                  radius={5 + 18 * Math.sqrt(p.photos / max)}
                  pathOptions={{ color: "#0a84ff", fillColor: "#0a84ff", fillOpacity: 0.35, weight: 1.5 }}
                >
                  <Popup>
                    {p.thumb ? <img src={media(p.thumb)} alt="" /> : null}
                    <b>{p.name}</b>
                    <div>
                      {p.photos} photos · {p.visits} visits{p.city ? ` · ${p.city}` : ""}
                    </div>
                    <a onClick={() => navigate(`/photos?place=${encodeURIComponent(p.id)}`)}>Show photos →</a>
                  </Popup>
                </CircleMarker>
              ))}
          </MapContainer>
        </div>
        <div style={{ maxHeight: "calc(100vh - 140px)", overflowY: "auto" }}>
          {places.slice(0, 80).map((p) => (
            <div key={p.id} className="row" style={{ padding: "6px 4px", cursor: "pointer", borderBottom: "1px solid var(--line)" }} onClick={() => navigate(`/photos?place=${encodeURIComponent(p.id)}`)}>
              {p.thumb ? <img src={media(p.thumb)} alt="" style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 6 }} /> : null}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>
                <div className="muted">
                  {p.city ?? ""} · {p.photos} photos · {p.visits} visits
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
