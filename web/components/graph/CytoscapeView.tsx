'use client';

// Graph viewer for an instance graph (the neighbourhood of one or a few
// objects) and for the schema graph. A node's colour and shape are its domain
// (lib/ontology-meta.ts); the layout puts the anchors in the middle, what
// points at them on the left and what they point at on the right
// (lib/graph-layout.ts). Nothing sits on the canvas but the detail card: the
// legend, the hint and the zoom buttons are a strip under it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type ElementsDefinition, type NodeSingular } from 'cytoscape';
import { Maximize, Minus, Plus, X } from 'lucide-react';

import type { Subgraph } from '@/lib/api-client';
import { CLASSES, DOMAINS, classMeta, domainOf } from '@/lib/ontology-meta';
import {
  BUS_STUB, MAX_SCALE, OUTLINE_LABEL, OUTLINE_STUB, layoutNeighbourhood, textWidth,
  type LayoutEdge, type LayoutNode,
} from '@/lib/graph-layout';
import { DomainGlyph } from './DomainGlyph';

interface Props {
  graph: Subgraph;
  /** Node ids to mark as the anchor (the object the graph is about): larger,
   *  with a light ring, and the middle of the layout. */
  anchorIds?: readonly string[];
  onNodeTap?: (nodeId: string, nodeLabel: string) => void;
  height?: number | string;
  /** Show the built-in detail card for a tapped node. Turn off where the page
   *  has its own inspector (objects/[type], schema). */
  detail?: boolean;
  /** What a tap does on this page, when it isn't the built-in detail card. */
  hint?: string;
  /** Legend rows: one per class in the graph (default), or one per domain —
   *  for a graph where every node is a class of its own (the schema). */
  legendBy?: 'class' | 'domain';
}

// Module-level default — a `= []` default would be a new array every render.
const NO_ANCHORS: readonly string[] = [];

// Canvas colours. Cytoscape draws to a canvas, so these are the token values
// (globals.css) spelled out: ink-975 surface, ink-600 hairline, ink-400 /
// ink-100 text.
const SURFACE = '#0f0f10';
const EDGE = '#3a3a3e';
const EDGE_ACTIVE = '#a1a1a6';
const TEXT = '#a1a1a6';
const TEXT_STRONG = '#ededed';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
/** Room kept free around the drawing. */
const PAD = { top: 20, right: 24, bottom: 20, left: 24 };
const NODE_HALF = 11; // half a node as drawn (22px)
const ROOT_HALF = 16; // half an anchor (32px)
const NOTE_GAP = 10; // outline: between the name of a node and the relationship named after it
const NOTE_CHAR = 6.4; // rough width of a character of a relationship name (10px)

/** Node properties tried, in order, for the name drawn next to a node. */
const NAME_KEYS = ['name_ko', 'label_ko', 'title_ko', 'retail_category_ko', 'name', 'name_en', 'gs1_brick_name_en'];

/** The business key of each class. A node without a name shows it: Category
 *  and Ingredient are loaded as key-only stubs, and Transaction, Touchpoint,
 *  Shipment and Inventory have no name at all. A code a person can look up
 *  reads better than a fragment of the database id. */
const KEY_BY_CLASS: Record<string, string> = {
  Product: 'sku_id', Brand: 'brand_id', Manufacturer: 'mfr_id', Category: 'gs1_brick_code',
  Ingredient: 'ingredient_id', Concern: 'concern_id', Trend: 'trend_id', Persona: 'persona_id',
  Review: 'review_id', Channel: 'channel_id', Region: 'region_code', Warehouse: 'wh_id',
  Carrier: 'carrier_id', Shipment: 'shipment_id', Event: 'event_id', Inventory: 'inv_id',
  Member: 'member_id', MembershipTier: 'tier_id', Campaign: 'campaign_id',
  Transaction: 'transaction_id', Touchpoint: 'touchpoint_id', IndustryCategory: 'industry_id',
};

/** `inci:titanium-dioxide` reads as "Titanium Dioxide"; a numeric or plain key
 *  (`10000247`, `tx_005697`) is shown as it is. */
function keyName(d: NodeData, label: string): string | undefined {
  const raw = d[KEY_BY_CLASS[label] ?? ''];
  if (raw == null || raw === '') return undefined;
  const key = String(raw);
  const slug = /^[a-z]+:(.+)$/.exec(key)?.[1];
  if (!slug || /^\d+$/.test(slug)) return key;
  return slug.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

const CELL_TEXT = 104; // stacked layers: width of a label under its node

// `textWidth` (lib/graph-layout.ts) stops counting at 132px, above this limit.
function fit(text: string, max: number): string {
  if (textWidth(text) <= max) return text;
  let out = '';
  for (const ch of text) {
    if (textWidth(`${out}${ch}…`) > max) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

/** A name on at most two lines of a cell, broken at spaces; what does not fit
 *  ends in "…". Cytoscape can wrap but cannot stop at two lines, and the
 *  stacked layout leaves room for two (lib/graph-layout.ts STACK_Y). */
function cellLabel(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  let first = '';
  let i = 0;
  for (; i < words.length; i += 1) {
    const next = first ? `${first} ${words[i]}` : words[i];
    if (first && textWidth(next) > CELL_TEXT) break;
    first = next;
  }
  const rest = words.slice(i).join(' ');
  return rest ? `${fit(first, CELL_TEXT)}\n${fit(rest, CELL_TEXT)}` : fit(first, CELL_TEXT);
}

/** Keys this component adds to node data; never shown as properties. */
const INTERNAL_KEYS = new Set(['id', 'label', '_name', '_cell', '_color', '_shape', '_domain', '_ring']);

type NodeData = Record<string, unknown>;

/** Dedupe nodes, name them, tag each with its domain colour and shape, and
 *  drop edges whose endpoints are missing. Cytoscape throws synchronously on
 *  duplicate ids and dangling edges (it surfaces as the Next.js "Application
 *  error" overlay), so nothing reaches it unchecked. */
function prepare(graph: Subgraph): { nodes: { data: NodeData }[]; edges: { data: NodeData }[] } {
  const seenNodeIds = new Set<string>();
  const nodes: { data: NodeData }[] = [];
  for (const n of graph.nodes ?? []) {
    const d = (n.data ?? {}) as NodeData;
    const id = String(d.id ?? '');
    if (!id || seenNodeIds.has(id)) continue;
    seenNodeIds.add(id);
    const label = typeof d.label === 'string' ? d.label : '';
    const named = NAME_KEYS.map((k) => d[k]).find((v) => typeof v === 'string' && v.trim() !== '');
    const name = (named as string | undefined) ?? keyName(d, label)
      ?? (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id);
    const domain = domainOf(label);
    nodes.push({
      data: {
        ...d, _name: name, _cell: cellLabel(name),
        _color: domain.color, _shape: domain.shape, _domain: domain.id,
      },
    });
  }

  // Same-domain, same-class nodes sit next to each other.
  const order = new Map(CLASSES.map((c, i) => [c.label, i]));
  nodes.sort((a, b) => {
    const ia = order.get(String(a.data.label ?? '')) ?? CLASSES.length;
    const ib = order.get(String(b.data.label ?? '')) ?? CLASSES.length;
    return ia - ib || String(a.data._name).localeCompare(String(b.data._name), 'ko');
  });

  // The API names a relationship in `label`; an edge has no id of its own.
  const seenEdgeIds = new Set<string>();
  const edges: { data: NodeData }[] = [];
  for (const e of graph.edges ?? []) {
    const d = (e.data ?? {}) as NodeData;
    const src = String(d.source ?? '');
    const tgt = String(d.target ?? '');
    if (!src || !tgt || !seenNodeIds.has(src) || !seenNodeIds.has(tgt)) continue;
    const type = String(d.type ?? d.label ?? '');
    const eid = String(d.id ?? `${src}|${type}|${tgt}`);
    if (seenEdgeIds.has(eid)) continue;
    seenEdgeIds.add(eid);
    edges.push({ data: { ...d, id: eid, type } });
  }
  return { nodes, edges };
}

/** Fit the drawing (labels included) into the canvas minus `PAD`, never
 *  larger than `MAX_SCALE` — a three-node graph should not fill the canvas.
 *  `room` keeps that much of the right of the drawing free, for text that is
 *  only drawn on hover. */
function fitInto(cy: cytoscape.Core, room = 0) {
  const box = cy.elements().boundingBox();
  const width = cy.width() - PAD.left - PAD.right;
  const height = cy.height() - PAD.top - PAD.bottom;
  if (!(box.w > 0) || !(box.h > 0) || width <= 0 || height <= 0) return;
  const w = box.w + room;
  const zoom = Math.max(MIN_ZOOM, Math.min(width / w, height / box.h, MAX_SCALE));
  cy.viewport({
    zoom,
    pan: {
      x: PAD.left + (width - w * zoom) / 2 - box.x1 * zoom,
      y: PAD.top + (height - box.h * zoom) / 2 - box.y1 * zoom,
    },
  });
}

function formatValue(v: unknown): string {
  if (v == null || v === '') return '-';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function CytoscapeView({
  graph, anchorIds = NO_ANCHORS, onNodeTap, height = 480, detail = true, hint, legendBy = 'class',
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  // Content-based dep: call sites pass inline `anchorIds={[id]}` arrays whose
  // identity changes on every render. Keying on the joined ids keeps the
  // cytoscape instance (zoom / pan / drag state) alive across re-renders.
  const anchorKey = anchorIds.join('\u0000');
  const [selected, setSelected] = useState<{ id: string; data: NodeData } | null>(null);
  // The legend row in focus: a class label, or a domain id with legendBy="domain".
  const [focusLabel, setFocusLabel] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Stable ref for the tap callback so the cytoscape effect doesn't reinitialize
  // every render (parent components recreate the function on each render).
  const onNodeTapRef = useRef(onNodeTap);
  onNodeTapRef.current = onNodeTap;

  // What is emphasised right now: a hovered node wins over the tapped one,
  // which wins over a class picked in the legend.
  const hoverRef = useRef<string | null>(null);
  const pinnedRef = useRef<string | null>(null);
  const focusLabelRef = useRef<string | null>(null);
  const focusKey = legendBy === 'domain' ? '_domain' : 'label';
  const focusKeyRef = useRef(focusKey);

  // What `arrange` lays out: the data of the graph on screen, its roots, and
  // whether the user has moved the view since the last automatic fit.
  const sceneRef = useRef<{ rings: boolean; nodes: LayoutNode[]; edges: LayoutEdge[] }>({
    rings: false, nodes: [], edges: [],
  });
  const rootsRef = useRef<string[]>([]);
  const touchedRef = useRef(false);

  const prepared = useMemo(() => prepare(graph), [graph]);

  // Legend rows: the classes (or domains) present in this graph, in domain order.
  const legend = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of prepared.nodes) {
      const key = String(n.data[focusKey] ?? '');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (focusKey === '_domain') {
      return DOMAINS.filter((d) => counts.has(d.id)).map((d) => ({
        label: d.id as string, ko: d.ko, count: counts.get(d.id) ?? 0, domain: d, title: `${d.ko} 클래스`,
      }));
    }
    const known = CLASSES.filter((c) => counts.has(c.label)).map((c) => {
      const domain = domainOf(c.label);
      return { label: c.label, ko: c.ko, count: counts.get(c.label) ?? 0, domain, title: `${c.ko} (${c.label}), ${domain.ko}` };
    });
    const unknown = [...counts.keys()]
      .filter((label) => !classMeta(label))
      .map((label) => {
        const ko = label || '기타';
        return { label, ko, count: counts.get(label) ?? 0, domain: domainOf(label), title: ko };
      });
    return [...known, ...unknown];
  }, [prepared, focusKey]);

  /** Fade everything outside the current emphasis and name the edges inside it. */
  const applyEmphasis = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.elements().removeClass('faded active');
      const nodeId = hoverRef.current ?? pinnedRef.current;
      let keep: cytoscape.CollectionReturnValue | null = null;
      if (nodeId) {
        const node = cy.getElementById(nodeId);
        if (node.length) keep = node.closedNeighborhood();
      } else if (focusLabelRef.current != null) {
        const wanted = focusLabelRef.current;
        const nodes = cy.nodes().filter((n) => n.data(focusKeyRef.current) === wanted || n.hasClass('anchor'));
        keep = nodes.union(nodes.edgesWith(nodes));
      }
      if (!keep) return;
      cy.elements().not(keep).addClass('faded');
      keep.edges().addClass('active');
    });
  }, []);

  /** Place the nodes for the canvas as it is now, point the labels away from
   *  the edges, and fit. A graph whose nodes carry `_ring` keeps the rings the
   *  concentric layout gave it; any other graph is laid out around its roots
   *  (lib/graph-layout.ts). */
  const arrange = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.resize();
    const scene = sceneRef.current;
    let room = 0;
    cy.batch(() => {
      cy.nodes().removeClass('label-right label-left label-top cell row');
      cy.edges().removeClass('near-source near-target bus tree at-root go-right go-left side-right side-left');
      if (scene.rings) {
        // Labels fan outwards instead of piling up under their nodes.
        // The middle of the node positions. Asking cytoscape for a bounding
        // box here would cache label bounds before the label classes change.
        const xs = cy.nodes().map((node) => node.position().x);
        const ys = cy.nodes().map((node) => node.position().y);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cyy = (Math.min(...ys) + Math.max(...ys)) / 2;
        cy.nodes().forEach((node) => {
          const p = node.position();
          const dx = p.x - cx;
          const dy = p.y - cyy;
          const dist = Math.hypot(dx, dy);
          if (dist < 1) return; // the centre node keeps its label underneath
          if (Math.abs(dx) / dist > 0.35) node.addClass(dx > 0 ? 'label-right' : 'label-left');
          else if (dy < 0) node.addClass('label-top');
        });
        return;
      }
      const plan = layoutNeighbourhood(scene.nodes, scene.edges, rootsRef.current, {
        width: cy.width() - PAD.left - PAD.right,
        height: cy.height() - PAD.top - PAD.bottom,
      });
      cy.nodes().forEach((node) => {
        const id = node.id();
        const at = plan.positions.get(id);
        if (at) node.position(at);
        const side = plan.labels.get(id);
        if (side && side !== 'bottom') node.addClass(`label-${side}`);
        if (plan.direction === 'stacked') node.addClass('cell');
        if (plan.direction === 'outline') node.addClass('row');
      });
      // Stacked layers are close together: the name of a relationship stays
      // at the middle of its edge.
      if (plan.direction === 'stacked') return;
      // Outline: the widest name at each depth, so the relationships named
      // after the names line up in a column.
      const widest = new Map<number, number>();
      if (plan.direction === 'outline') {
        cy.nodes().forEach((node) => {
          const depth = Math.abs(plan.levels.get(node.id()) ?? 0);
          const width = textWidth(String(node.data('_name') ?? node.id()));
          widest.set(depth, Math.max(widest.get(depth) ?? 0, width));
        });
      }
      cy.edges().forEach((edge) => {
        const source = edge.source().id();
        const target = edge.target().id();
        const from = Math.abs(plan.levels.get(source) ?? 0);
        const to = Math.abs(plan.levels.get(target) ?? 0);
        if (from === to) return;
        // A relationship is named next to its outer end, where the edges are
        // furthest apart — at the middle they all meet near the root.
        const outward = to > from;
        edge.addClass(outward ? 'near-target' : 'near-source');
        const outer = outward ? target : source;
        if (plan.direction === 'outline') {
          // An indented list: out of the parent sideways, down, and into the
          // row of the child. The name of the relationship follows the name
          // of the child, so it needs to know where that name ends.
          const name = String(edge.data('type') ?? '');
          const label = widest.get(Math.max(from, to)) ?? 0;
          edge.data('_note', NODE_HALF + OUTLINE_LABEL + label + NOTE_GAP + (name.length * NOTE_CHAR) / 2);
          room = Math.max(room, NOTE_GAP + name.length * NOTE_CHAR);
          edge.addClass(cy.getElementById(outward ? source : target).hasClass('anchor') ? 'tree at-root' : 'tree');
          return;
        }
        if (!plan.bussed.has(outer)) return;
        // Behind another line of its layer: the edge runs at right angles
        // through the corridor the layout left free, not through that line.
        const right = (plan.positions.get(outer)?.x ?? 0) > 0;
        edge.addClass(['bus', right ? 'side-right' : 'side-left', outward === right ? 'go-right' : 'go-left'].join(' '));
      });
    });
    fitInto(cy, room);
    touchedRef.current = false;
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    setRenderError(null);
    setSelected(null);
    setFocusLabel(null);
    hoverRef.current = null;
    pinnedRef.current = null;
    focusLabelRef.current = null;

    const elements: ElementsDefinition = {
      nodes: prepared.nodes as ElementsDefinition['nodes'],
      edges: prepared.edges as ElementsDefinition['edges'],
    };
    const presetRings = prepared.nodes.length > 0 && prepared.nodes.every((n) => typeof n.data._ring === 'number');
    sceneRef.current = {
      rings: presetRings,
      nodes: prepared.nodes.map((n) => ({
        id: String(n.data.id), group: String(n.data.label ?? ''), label: String(n.data._name ?? ''),
      })),
      edges: prepared.edges.map((e) => [String(e.data.source), String(e.data.target)] as const),
    };
    // The canvas can't use a CSS variable, so hand it the resolved families.
    const fontFamily = getComputedStyle(ref.current).fontFamily || 'system-ui, sans-serif';

    let cy: cytoscape.Core;
    try {
      cy = cytoscape({
        container: ref.current,
        elements,
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM,
        style: [
          {
            selector: 'node',
            style: {
              'background-color': 'data(_color)',
              // The cast: cytoscape's typings want a literal shape, the value is a mapper.
              shape: 'data(_shape)' as cytoscape.Css.NodeShape,
              width: 22,
              height: 22,
              // A surface-coloured ring keeps touching marks apart.
              'border-width': 2,
              'border-color': SURFACE,
              label: 'data(_name)',
              'font-family': fontFamily,
              'font-size': '12px',
              color: TEXT,
              'text-wrap': 'ellipsis',
              'text-max-width': '132px',
              'text-valign': 'bottom',
              'text-halign': 'center',
              'text-margin-y': 4,
              // Labels sit on a patch of the surface so an edge never strikes through them.
              'text-background-color': SURFACE,
              'text-background-opacity': 0.85,
              'text-background-padding': '2px',
              'text-background-shape': 'roundrectangle',
              'transition-property': 'opacity',
              'transition-duration': 150,
            },
          },
          // Labels point away from the edges (classes set by `arrange`).
          { selector: 'node.label-right', style: { 'text-halign': 'right', 'text-valign': 'center', 'text-margin-x': 6, 'text-margin-y': 0 } },
          { selector: 'node.label-left', style: { 'text-halign': 'left', 'text-valign': 'center', 'text-margin-x': -6, 'text-margin-y': 0 } },
          { selector: 'node.label-top', style: { 'text-valign': 'top', 'text-margin-y': -4 } },
          // Stacked layers: a label has the width of its cell and takes at most
          // two lines. `_cell` carries its own line break; the wider limit only
          // keeps cytoscape from breaking a line again.
          {
            selector: 'node.cell',
            style: {
              label: 'data(_cell)',
              'text-wrap': 'wrap',
              'text-max-width': '128px',
            },
          },
          {
            selector: 'edge',
            style: {
              width: 1,
              'line-color': EDGE,
              'target-arrow-color': EDGE,
              'target-arrow-shape': 'triangle',
              'arrow-scale': 0.7,
              'curve-style': 'bezier',
              'transition-property': 'opacity, line-color',
              'transition-duration': 150,
            },
          },
          // Relationship names appear only on the edges in focus.
          {
            selector: 'edge.active',
            style: {
              'line-color': EDGE_ACTIVE,
              'target-arrow-color': EDGE_ACTIVE,
              label: 'data(type)',
              'font-family': fontFamily,
              'font-size': '10px',
              color: TEXT,
              'text-rotation': 'autorotate',
              'text-background-color': SURFACE,
              'text-background-opacity': 0.9,
              'text-background-padding': '2px',
              'z-index': 5,
            },
          },
          // Around a root the name sits level, next to the outer node: one
          // name per row, like a table.
          {
            selector: 'edge.near-target.active',
            style: { label: '', 'target-label': 'data(type)', 'target-text-offset': 68 },
          },
          {
            selector: 'edge.near-source.active',
            style: { label: '', 'source-label': 'data(type)', 'source-text-offset': 68 },
          },
          // An edge to a node behind another line of its layer: straight to
          // the lane before that line, along it, and a short stub into the node.
          { selector: 'edge.bus', style: { 'curve-style': 'taxi', 'taxi-turn-min-distance': 4 } },
          { selector: 'edge.bus.go-right', style: { 'taxi-direction': 'rightward' } },
          { selector: 'edge.bus.go-left', style: { 'taxi-direction': 'leftward' } },
          { selector: 'edge.bus.near-target', style: { 'taxi-turn': `-${BUS_STUB}px`, 'target-text-offset': 12 } },
          { selector: 'edge.bus.near-source', style: { 'taxi-turn': `${BUS_STUB}px`, 'source-text-offset': 12 } },
          { selector: 'edge.bus.side-right', style: { 'target-text-margin-x': -56, 'source-text-margin-x': -56 } },
          { selector: 'edge.bus.side-left', style: { 'target-text-margin-x': 56, 'source-text-margin-x': 56 } },
          // An indented list (the outline plan): the edge turns down just
          // after its parent and into the row of its child; the label of a
          // row starts after the line going down.
          { selector: 'edge.tree', style: { 'curve-style': 'taxi', 'taxi-turn-min-distance': 4 } },
          // Cytoscape measures the turn from the edge of the node, and falls
          // back to an L through the other rows if it is not between the two.
          { selector: 'edge.tree.near-target', style: { 'taxi-direction': 'rightward', 'taxi-turn': `${OUTLINE_STUB - NODE_HALF}px` } },
          { selector: 'edge.tree.near-source', style: { 'taxi-direction': 'leftward', 'taxi-turn': `-${OUTLINE_STUB - NODE_HALF}px` } },
          { selector: 'edge.tree.near-target.at-root', style: { 'taxi-turn': `${OUTLINE_STUB - ROOT_HALF}px` } },
          { selector: 'edge.tree.near-source.at-root', style: { 'taxi-turn': `-${OUTLINE_STUB - ROOT_HALF}px` } },
          {
            selector: 'edge.tree.near-target.active',
            style: { 'target-text-offset': 0, 'target-text-margin-x': 'data(_note)' } as unknown as cytoscape.Css.Edge,
          },
          {
            selector: 'edge.tree.near-source.active',
            style: { 'source-text-offset': 0, 'source-text-margin-x': 'data(_note)' } as unknown as cytoscape.Css.Edge,
          },
          { selector: 'node.row', style: { 'text-margin-x': OUTLINE_LABEL - NODE_HALF } },
          { selector: '.faded', style: { opacity: 0.14 } },
          {
            selector: 'node.anchor',
            style: {
              width: 32,
              height: 32,
              'border-width': 2,
              'border-color': TEXT_STRONG,
              color: TEXT_STRONG,
              'z-index': 10,
            },
          },
          { selector: 'node.anchor.row', style: { 'text-margin-x': OUTLINE_LABEL - ROOT_HALF } },
          { selector: 'node:selected', style: { 'border-width': 2, 'border-color': TEXT_STRONG, color: TEXT_STRONG } },
        ],
        // A caller that knows the rings sets `_ring` on every node (higher is
        // closer to the centre); nodes keep their order along a ring. Any
        // other graph starts unplaced and is laid out by `arrange`.
        layout: (presetRings
          ? {
              name: 'concentric',
              animate: false,
              minNodeSpacing: 36,
              avoidOverlap: true,
              startAngle: (3 / 2) * Math.PI,
              concentric: (node: NodeSingular) => Number(node.data('_ring') ?? 0),
              levelWidth: () => 1,
            }
          : { name: 'preset' }) as cytoscape.LayoutOptions,
      });
    } catch (err) {
      // Last-resort guard — even after dedup/dangling-edge filtering, malformed
      // styles or container state could throw. Surface a readable message
      // instead of letting Next.js render the global error overlay.
      const msg = err instanceof Error ? err.message : String(err);
      console.error('CytoscapeView: cytoscape() threw —', err);
      setRenderError(msg);
      return;
    }

    cyRef.current = cy;

    // Placement and the first fit happen in the anchor effect below, which
    // runs after this one in the same commit and knows the roots.

    cy.on('tap', 'node', (evt) => {
      const node = evt.target as NodeSingular;
      const data = node.data() as NodeData;
      const id = String(data.id ?? '');
      pinnedRef.current = id;
      setSelected({ id, data });
      applyEmphasis();
      const cb = onNodeTapRef.current;
      if (cb) cb(id, String(data.label ?? ''));
    });

    cy.on('tap', (evt) => {
      if (evt.target !== cy) return;
      pinnedRef.current = null;
      setSelected(null);
      applyEmphasis();
    });

    cy.on('mouseover', 'node', (evt) => {
      const data = (evt.target as NodeSingular).data() as NodeData;
      hoverRef.current = String(data.id ?? '');
      applyEmphasis();
    });
    cy.on('mouseout', 'node', () => {
      hoverRef.current = null;
      applyEmphasis();
    });
    // Cytoscape only reports a node's mouseout while the pointer is still on
    // the canvas; leaving the canvas straight from a node would leave the
    // emphasis on.
    const container = ref.current;
    const clearHover = () => {
      if (hoverRef.current === null) return;
      hoverRef.current = null;
      applyEmphasis();
    };
    container.addEventListener('mouseleave', clearHover);

    // Once the user has moved the view it is theirs: a resize keeps it.
    cy.on('scrollzoom pinchzoom dragpan', () => { touchedRef.current = true; });
    cy.on('dragfree', 'node', () => { touchedRef.current = true; });

    // Keep the drawing in step with the container (e.g. the inspector pane
    // opening): lay it out again for the new size, unless the user has moved
    // the view — then only the canvas is resized.
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => { if (touchedRef.current) cy.resize(); else arrange(); })
        : null;
    observer?.observe(container);

    return () => {
      observer?.disconnect();
      container.removeEventListener('mouseleave', clearHover);
      cyRef.current = null;
      cy.destroy();
    };
    // Rebuild only when the graph data changes. `onNodeTap` is read via
    // onNodeTapRef and anchors are applied by the effect below, so neither
    // tears the instance down on parent re-renders.
  }, [prepared, applyEmphasis, arrange]);

  // Anchors — marked and laid out around on anchor change without rebuilding
  // the graph, and after every rebuild (this effect runs after the one above).
  useEffect(() => {
    rootsRef.current = anchorKey ? anchorKey.split('\u0000') : [];
    const cy = cyRef.current;
    if (!cy) return;
    cy.nodes().removeClass('anchor');
    for (const nid of rootsRef.current) {
      const n = cy.getElementById(nid);
      if (n.length) n.addClass('anchor');
    }
    arrange();
  }, [prepared, anchorKey, arrange]);

  // Legend focus — fades every class (or domain) but the chosen one.
  useEffect(() => {
    focusLabelRef.current = focusLabel;
    focusKeyRef.current = focusKey;
    applyEmphasis();
  }, [focusLabel, focusKey, applyEmphasis]);

  const zoomBy = (factor: number) => {
    const cy = cyRef.current;
    if (!cy) return;
    touchedRef.current = true;
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  };
  const closeDetail = () => {
    pinnedRef.current = null;
    setSelected(null);
    applyEmphasis();
  };

  const nodeCount = prepared.nodes.length;
  const tapHint = hint ?? (detail ? '노드를 누르면 속성을 표시합니다' : '');
  const selectedMeta = selected ? classMeta(String(selected.data.label ?? '')) : undefined;
  const selectedDomain = selected ? domainOf(String(selected.data.label ?? '')) : undefined;
  const properties = selected
    ? Object.entries(selected.data).filter(([k]) => !INTERNAL_KEYS.has(k))
    : [];

  return (
    // The box has the height; the canvas takes what the legend leaves, so
    // nothing is ever drawn underneath the legend.
    <div
      className="graph-box flex w-full flex-col overflow-hidden rounded-lg border border-ink-700 bg-ink-975"
      style={{ height: typeof height === 'number' ? `${height}px` : height, minHeight: 320 }}
    >
      <div className="relative min-h-0 flex-1">
        {/* Cytoscape forces `position: relative` on its container, so the
            container cannot be the positioned box itself: this wrapper is,
            and the container fills it. */}
        <div className="absolute inset-0">
          <div
            ref={ref}
            role="img"
            aria-label={`관계 그래프: 노드 ${nodeCount}개, 관계 ${prepared.edges.length}개`}
            className="h-full w-full"
          />
        </div>

        {nodeCount === 0 && !renderError && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-ink-500 pointer-events-none">
            표시할 관계가 없습니다
          </div>
        )}

        {renderError && (
          <div role="alert" className="notice notice-warn absolute inset-3 flex items-center justify-center text-center">
            그래프를 그리지 못했습니다: {renderError}
          </div>
        )}

        {detail && selected && (
          <div className="pop-in absolute top-3 right-3 w-72 max-h-[calc(100%-1.5rem)] overflow-y-auto card p-4 shadow-[0_8px_24px_rgb(0_0_0/0.4)] z-10">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs text-ink-400">
                  {selectedDomain && <DomainGlyph domain={selectedDomain} />}
                  <span>{selectedMeta?.ko ?? String(selected.data.label ?? '노드')}</span>
                </div>
                <h4 className="mt-1 text-sm font-medium text-ink-100 break-words">
                  {String(selected.data._name ?? selected.id)}
                </h4>
              </div>
              <button type="button" onClick={closeDetail} aria-label="노드 상세 닫기" className="btn btn-ghost btn-sm w-8 px-0 shrink-0 -mt-1 -mr-1">
                <X strokeWidth={1.5} />
              </button>
            </div>
            <div className="mt-2"><span className="sku-tag">{selected.id}</span></div>
            {properties.length > 0 && (
              <dl className="mt-4 space-y-2">
                {properties.slice(0, 12).map(([k, v]) => (
                  <div key={k}>
                    <dt className="font-mono text-2xs text-ink-500">{k}</dt>
                    <dd className="text-xs text-ink-100 break-words line-clamp-3">{formatValue(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {properties.length > 12 && (
              <div className="mt-3 text-2xs text-ink-500">외 {properties.length - 12}개 속성</div>
            )}
          </div>
        )}
      </div>

      {/* Under the canvas, never on it: the legend (colour and shape are
          the domain; each entry is a class in this graph with its node
          count, and picking one fades the rest), how to move around, and
          the zoom buttons. */}
      {nodeCount > 0 && !renderError && (
        <div className="flex shrink-0 items-start gap-2 border-t border-ink-700 px-2 py-1">
          <ul aria-label="범례" className="flex max-h-28 min-w-0 flex-1 flex-wrap gap-x-1 overflow-y-auto py-0.5">
            {legend.map((row) => {
              const on = focusLabel === row.label;
              return (
                <li key={row.label}>
                  <button
                    type="button"
                    aria-pressed={on}
                    title={row.title}
                    onClick={() => setFocusLabel(on ? null : row.label)}
                    className={[
                      'h-6 px-2 rounded-sm flex items-center gap-1.5 text-xs whitespace-nowrap transition-colors',
                      on ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100',
                    ].join(' ')}
                  >
                    <DomainGlyph domain={row.domain} />
                    <span>{row.ko}</span>
                    <span className="font-mono text-2xs text-ink-500">{row.count}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="graph-hint max-w-64 shrink-0 self-center text-right text-2xs leading-4 text-ink-500">
            드래그로 이동, 휠로 확대
            {tapHint && <><br />{tapHint}</>}
          </p>
          <div className="flex shrink-0 gap-1">
            <button type="button" onClick={() => zoomBy(0.8)} aria-label="축소" title="축소" className="btn btn-ghost btn-sm h-7 w-7 px-0">
              <Minus strokeWidth={1.5} />
            </button>
            <button type="button" onClick={() => zoomBy(1.25)} aria-label="확대" title="확대" className="btn btn-ghost btn-sm h-7 w-7 px-0">
              <Plus strokeWidth={1.5} />
            </button>
            <button type="button" onClick={arrange} aria-label="화면에 맞춤" title="화면에 맞춤" className="btn btn-ghost btn-sm h-7 w-7 px-0">
              <Maximize strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
