'use client';

// Korean sido map: choropleth + warehouse markers + lanes.
//
// react-simple-maps (d3-geo) over the 17-sido GeoJSON in
// /public/korea-provinces.json. feature.properties.code is the KOSTAT
// 행정구역코드 ("11" for 서울), the same value as Region.region_code, so fills
// and selection resolve directly.
//
// Colour carries one thing here: the region value. Markers are neutral and
// differ by shape, lanes are neutral and the ones that matter are lighter, the
// selection is a light outline. The legends below are the only place the
// encodings are spelled out — pages render them instead of describing colours.

import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  ComposableMap, Geographies, Geography, Marker as MapPoint, Line,
} from 'react-simple-maps';
import type { GeographyProps } from 'react-simple-maps';

const GEO_URL = '/korea-provinces.json';

export type MarkerType = 'mfr' | 'rdc' | '3pl' | 'lastmile';

export type Marker = {
  id: string;
  name: string;
  type: MarkerType;
  coordinates: [number, number]; // [lng, lat]
  tone?: 'normal' | 'highlight' | 'warning';
  /** Cold-chain site: drawn hollow. */
  cold?: boolean;
};

export type Lane = {
  id: string;
  from: [number, number];
  to: [number, number];
  carrier_id: string;
  /** 'highlight' for the lanes of the selected carrier or warehouse. */
  tone?: 'normal' | 'highlight';
};

/** 'value' for an amount (members, candidates, LTV), 'risk' where more is worse. */
export type FillScale = 'value' | 'risk';

export type RegionFill = {
  region_code: string;
  /** 0..1, normalised by the page. */
  value: number;
  scale?: FillScale;
};

export const MARKER_TYPE_LABEL: Record<MarkerType, string> = {
  mfr: '제조사 DC',
  rdc: '채널 RDC',
  '3pl': '3PL 허브',
  lastmile: '라스트마일',
};

export const MARKER_TYPES = Object.keys(MARKER_TYPE_LABEL) as MarkerType[];

// Token values (app/globals.css) spelled out, because SVG presentation
// attributes take colours, not classes.
const INK_50 = '#f5f5f6';
const INK_100 = '#ededed';
const INK_500 = '#85858b';
const INK_600 = '#3a3a3e';
const INK_700 = '#2b2b2e';
const INK_900 = '#19191b';
const INK_975 = '#0f0f10';
const BAD = '#f0676a';
const SCALE_TOP: Record<FillScale, string> = { value: '#6c9ce8', risk: BAD };

/** Five steps from the empty region colour to the top of the scale. */
const STEPS = [0.22, 0.4, 0.58, 0.78, 1];

function mix(from: string, to: string, t: number): string {
  const a = parseInt(from.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const ch = (shift: number) => {
    const x = (a >> shift) & 255;
    const y = (b >> shift) & 255;
    return Math.round(x + (y - x) * t);
  };
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

// A region with no value. One step lighter than a hairline so the land reads
// against the card (ink-900); the borders between regions are the card colour.
const LAND = mix(INK_700, INK_600, 0.5);
const BORDER = INK_900;

/** Fill of a region for a 0..1 value. 0 (or less) is the empty region colour. */
export function fillFor(value: number, scale: FillScale = 'value'): string {
  if (!(value > 0)) return LAND;
  const step = Math.min(STEPS.length - 1, Math.floor(Math.min(1, value) * STEPS.length));
  return mix(LAND, SCALE_TOP[scale], STEPS[step]);
}

/** Legend of a choropleth: the five steps between two captions. */
export function ScaleLegend({
  scale = 'value', label, low = '낮음', high = '높음',
}: { scale?: FillScale; label: string; low?: string; high?: string }) {
  return (
    <div className="flex items-center gap-2 text-2xs text-ink-500">
      <span className="text-ink-400">{label}</span>
      <span>{low}</span>
      <span className="flex overflow-hidden rounded-sm" aria-hidden>
        {STEPS.map((t) => (
          <span key={t} className="h-2 w-5" style={{ backgroundColor: mix(LAND, SCALE_TOP[scale], t) }} />
        ))}
      </span>
      <span>{high}</span>
    </div>
  );
}

/** Half-size of each marker, in map units. The map is drawn at 0.55 to 0.75
 *  px per unit, so these come out 6 to 12 px across. */
const MARKER_R: Record<MarkerType, number> = { mfr: 7, rdc: 7.5, '3pl': 9, lastmile: 5 };

function MarkerShape({ type, fill, stroke, strokeWidth }: {
  type: MarkerType; fill: string; stroke: string; strokeWidth: number;
}) {
  const r = MARKER_R[type];
  const paint = { fill, stroke, strokeWidth };
  if (type === 'mfr') return <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={1} {...paint} />;
  if (type === '3pl') return <path d={`M0 ${-r}L${r} 0L0 ${r}L${-r} 0Z`} {...paint} />;
  return <circle r={r} {...paint} />;
}

/** A marker as drawn on the map, for legends and list rows. */
export function MarkerGlyph({ type, cold = false }: { type: MarkerType; cold?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="-10 -10 20 20" aria-hidden className="shrink-0">
      <MarkerShape
        type={type}
        fill={cold ? 'transparent' : INK_100}
        stroke={cold ? INK_100 : 'none'}
        strokeWidth={cold ? 2 : 0}
      />
    </svg>
  );
}

/** Legend of the marker shapes (and the hollow cold-chain variant). */
export function MarkerLegend({ types = MARKER_TYPES, cold = false }: { types?: readonly MarkerType[]; cold?: boolean }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-ink-400">
      {types.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <MarkerGlyph type={t} /> {MARKER_TYPE_LABEL[t]}
        </li>
      ))}
      {cold && (
        <li className="flex items-center gap-1.5">
          <MarkerGlyph type="rdc" cold /> 콜드체인
        </li>
      )}
    </ul>
  );
}

type GeographyStyles = Record<'default' | 'hover' | 'pressed', CSSProperties>;

/** react-simple-maps 5 takes one plain `style`. This keeps the state switch v3
 *  did internally: hover for the pointer and for keyboard focus, pressed while
 *  the button is down. */
function StatefulGeography({ styles, ...rest }: Omit<GeographyProps, 'ref' | 'style'> & { styles: GeographyStyles }) {
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(false);
  const leave = () => { setActive(false); setPressed(false); };
  return (
    <Geography
      {...rest}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={leave}
      onFocus={() => setActive(true)}
      onBlur={leave}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      style={styles[pressed ? 'pressed' : active ? 'hover' : 'default']}
    />
  );
}

export type KoreaMapViewProps = {
  markers?: Marker[];
  lanes?: Lane[];
  regionFills?: RegionFill[];
  selectedRegionCode?: string | null;
  selectedMarkerId?: string | null;
  onRegionClick?: (region_code: string, name: string) => void;
  onMarkerClick?: (markerId: string) => void;
  showLanes?: boolean;
  height?: number | string;
};

// The 17 sido in /public/korea-provinces.json span 124.61°E to 130.92°E
// (백령도 to 울릉도) and 33.19°N to 38.61°N. In Mercator that box is 0.1101
// wide and 0.1169 tall, so the viewBox has the same 0.94 ratio and the scale
// leaves 20 units of margin on each side: (940 - 40) / 0.1101.
const VIEW_W = 940;
const VIEW_H = 1000;
const MAP_CENTER: [number, number] = [127.767, 35.947];
const MAP_SCALE = 8170;

export function KoreaMapView({
  markers = [], lanes = [], regionFills = [],
  selectedRegionCode = null, selectedMarkerId = null,
  onRegionClick, onMarkerClick, showLanes = true, height = 720,
}: KoreaMapViewProps) {
  const fillByRegion = useMemo(() => {
    const m = new Map<string, RegionFill>();
    for (const f of regionFills) m.set(f.region_code, f);
    return m;
  }, [regionFills]);

  // Highlighted lanes are drawn last so they sit on top of the rest.
  const orderedLanes = useMemo(
    () => [...lanes].sort((a, b) => Number(a.tone === 'highlight') - Number(b.tone === 'highlight')),
    [lanes],
  );
  const anyLaneHighlighted = lanes.some((l) => l.tone === 'highlight');

  return (
    <div className="flex w-full justify-center" style={{ height }}>
      <ComposableMap
        projection="geoMercator"
        projectionConfig={{ center: MAP_CENTER, scale: MAP_SCALE }}
        width={VIEW_W}
        height={VIEW_H}
        style={{ width: 'auto', height: '100%' }}
      >
        <Geographies geography={GEO_URL}>
          {({ geographies }: { geographies: any[] }) =>
            geographies.map((geo) => {
              const code = String(geo.properties?.code ?? '');
              const fill = fillByRegion.get(code);
              const isSelected = selectedRegionCode === code;
              const base = fill ? fillFor(fill.value, fill.scale) : LAND;
              return (
                <StatefulGeography
                  key={geo.rsmKey}
                  geography={geo}
                  onClick={() => onRegionClick?.(code, String(geo.properties?.name ?? ''))}
                  styles={{
                    default: {
                      fill: base,
                      stroke: isSelected ? INK_50 : BORDER,
                      strokeWidth: isSelected ? 2.5 : 1,
                      outline: 'none',
                      cursor: onRegionClick ? 'pointer' : 'default',
                    },
                    hover: {
                      fill: onRegionClick ? mix(base, INK_50, 0.12) : base,
                      stroke: isSelected ? INK_50 : INK_500,
                      strokeWidth: isSelected ? 2.5 : 1.5,
                      outline: 'none',
                      cursor: onRegionClick ? 'pointer' : 'default',
                    },
                    pressed: { fill: base, stroke: INK_50, strokeWidth: 2.5, outline: 'none' },
                  }}
                />
              );
            })
          }
        </Geographies>

        {showLanes && orderedLanes.map((lane) => {
          const on = lane.tone === 'highlight';
          return (
            <Line
              key={lane.id}
              from={lane.from}
              to={lane.to}
              stroke={on ? INK_100 : INK_500}
              strokeWidth={on ? 2 : 1}
              strokeOpacity={on ? 0.9 : anyLaneHighlighted ? 0.2 : 0.5}
              strokeLinecap="round"
            />
          );
        })}

        {markers.map((m) => {
          const type: MarkerType = m.type in MARKER_R ? m.type : 'lastmile';
          const isOn = m.tone === 'highlight' || selectedMarkerId === m.id;
          const solid = m.tone === 'warning' ? BAD : INK_100;
          return (
            <MapPoint
              key={m.id}
              coordinates={m.coordinates}
              onClick={() => onMarkerClick?.(m.id)}
              style={{ cursor: onMarkerClick ? 'pointer' : 'default' }}
            >
              <title>{m.name}</title>
              {isOn && <circle r={MARKER_R[type] + 6} fill="none" stroke={INK_50} strokeWidth={2} />}
              <MarkerShape
                type={type}
                fill={m.cold ? INK_975 : solid}
                stroke={m.cold ? solid : INK_975}
                strokeWidth={m.cold ? 2 : 1.5}
              />
            </MapPoint>
          );
        })}
      </ComposableMap>
    </div>
  );
}
