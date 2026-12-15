// web/lib/graph-layout.ts
// Layout for an instance graph: the neighbourhood of one or a few objects.
//
// The objects the graph is about (the roots) sit in the middle. What points
// at them goes to one side and what they point at to the other, one hop per
// layer, so a relationship reads in the direction of its arrow and every
// label gets a line of its own. A ring has neither property: its labels
// shrink with the node count and collide at the top and bottom.
//
// The layers run left to right. Normally a label sits beside its node
// ("columns") and a long layer wraps into several lines; where that is too
// wide (three layers in a side pane) the labels go under the nodes and the
// layers move closer ("stacked"). A tree in a pane too narrow for either is
// drawn as an indented list, one node per row ("outline"), which spends the
// height instead. Every variant is laid out and the one that fits the canvas
// at the largest scale is used.
//
// An edge must never run through a node it does not belong to — it reads as
// a chain. A straight edge to the second line of a wrapped layer would cross
// the first line, so those nodes are reported as `bussed`: their edge is to
// be drawn at right angles, along a corridor the layout keeps free between
// two rows at the height of the root.
// Pure geometry, no cytoscape: `CytoscapeView` applies the positions.

export interface LayoutNode {
  id: string;
  /** Nodes of one group (the class) stay together within a layer. */
  group: string;
  /** The text drawn next to the node; only its width matters here. */
  label?: string;
}

export type LayoutEdge = readonly [source: string, target: string];
export type LabelSide = "left" | "right" | "bottom";

export interface LayoutPlan {
  direction: "columns" | "stacked" | "outline";
  positions: Map<string, { x: number; y: number }>;
  labels: Map<string, LabelSide>;
  /** Signed hops from the roots: negative points at them, positive is pointed at. */
  levels: Map<string, number>;
  /** First-layer nodes behind another line of their layer: draw their edge
   *  to the root at right angles (see the note at the top). */
  bussed: Set<string>;
  /** Extent of the drawing with its labels — an estimate, used to pick the plan. */
  width: number;
  height: number;
}

/** The graph is never drawn larger than this, however few nodes it has. */
export const MAX_SCALE = 1.2;

const NODE = 22; // node size
const ROW = 28; // columns: pitch of the nodes in a line
const ROOT_ROW = 52; // pitch of the roots; their labels sit underneath
const GROUP_GAP = 8; // columns: extra room where the group changes
const SPOKE = 140; // columns: roots to the first layer, room for the edges to fan out
const LAYER_GAP = 72; // columns: between further layers, after the label
const LABEL_MAX = 132; // the canvas truncates a label at this width
const LABEL_PAD = 34; // half a node, the gap to its label, breathing room
/** A bussed edge turns this far from the centre of its node. */
export const BUS_STUB = 24;
const BUS_LANE = 26; // extra pitch between the lines of a wrapped layer, for the bus
const LABEL_BELOW = 36; // half a node and one line of label under it
const STACK_X = 120; // stacked: pitch of the layers (labels wrap at 104)
const STACK_Y = 62; // stacked: pitch of the nodes of a layer (two lines of label)
const INDENT = 40; // outline: a child starts this far right of its parent
const OUTLINE_ROW = 30; // outline: pitch of the rows
/** An outline edge leaves its parent sideways and turns down this far from its centre. */
export const OUTLINE_STUB = 22;
/** Outline: a label starts this far from the centre of its node, clear of the edges going down. */
export const OUTLINE_LABEL = 28;
const OUTLINE_ROOT = 16; // outline: half the root, which is larger than the rest
const OUTLINE_NOTE = 80; // outline: room after a label for the name of the relationship

// Lines per layer to try, longest first: on a tie the plan with fewer wraps wins.
const COLUMN_WRAPS = [Number.MAX_SAFE_INTEGER, 40, 32, 24, 20, 16, 14, 12, 10, 8, 6];
// Columns read better (the whole label on one line beside its node, and the
// side says which way the relationship points), so another plan has to fit a
// third larger to win.
const HANDICAP = { columns: 1, stacked: 0.75, outline: 0.75 };

interface Scene {
  byLevel: Map<number, string[]>;
  levels: Map<string, number>;
  /** The node each node was reached from; the roots have none. */
  parent: Map<string, string>;
  /** Pairs of connected nodes, whatever the number and direction of their edges. */
  links: number;
  group: Map<string, string>;
  labelWidth: Map<string, number>;
}

/** Rough width of a label on the canvas: Hangul and CJK are full-width. */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += ch.codePointAt(0)! > 0x2e80 ? 12 : 6.8;
  return Math.min(LABEL_MAX, width);
}

function buildScene(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  roots: readonly string[],
): Scene {
  const adjacency = new Map<string, Set<string>>();
  for (const n of nodes) adjacency.set(n.id, new Set());
  const directed = new Set<string>();
  for (const [source, target] of edges) {
    if (source === target || !adjacency.has(source) || !adjacency.has(target)) continue;
    adjacency.get(source)!.add(target);
    adjacency.get(target)!.add(source);
    directed.add(`${source}\u0000${target}`);
  }

  // Breadth-first from the roots. One hop out, the side is the direction of
  // the relationship; further out a node stays on its parent's side.
  const levels = new Map<string, number>();
  const parent = new Map<string, string>();
  const queue: string[] = [];
  let head = 0;
  const flood = () => {
    while (head < queue.length) {
      const id = queue[head++];
      const level = levels.get(id)!;
      for (const next of adjacency.get(id)!) {
        if (levels.has(next)) continue;
        const side = level === 0 ? (directed.has(`${id}\u0000${next}`) ? 1 : -1) : Math.sign(level);
        levels.set(next, level + side);
        parent.set(next, id);
        queue.push(next);
      }
    }
  };
  for (const id of roots) {
    if (!adjacency.has(id) || levels.has(id)) continue;
    levels.set(id, 0);
    queue.push(id);
  }
  flood();
  // Whatever the roots don't reach hangs off its own best-connected node.
  for (;;) {
    let best: string | null = null;
    for (const n of nodes) {
      if (levels.has(n.id)) continue;
      if (best === null || adjacency.get(n.id)!.size > adjacency.get(best)!.size) best = n.id;
    }
    if (best === null) break;
    levels.set(best, 0);
    queue.push(best);
    flood();
  }

  // Roots keep the order they were given in; everything else the input order
  // (the caller sorts by class), then each layer follows the layer before it
  // so edges between neighbouring layers cross as little as possible.
  const byLevel = new Map<number, string[]>();
  const rootRank = new Map(roots.map((id, i) => [id, i]));
  for (const n of nodes) {
    const level = levels.get(n.id)!;
    if (!byLevel.has(level)) byLevel.set(level, []);
    byLevel.get(level)!.push(n.id);
  }
  const first = byLevel.get(0);
  if (first) {
    const inputRank = new Map(first.map((id, i) => [id, i]));
    first.sort(
      (a, b) =>
        (rootRank.get(a) ?? roots.length) - (rootRank.get(b) ?? roots.length) ||
        inputRank.get(a)! - inputRank.get(b)!,
    );
  }
  for (const sign of [1, -1]) {
    for (let d = 1; byLevel.has(sign * d); d++) {
      const inner = new Map(byLevel.get(sign * (d - 1))!.map((id, i) => [id, i]));
      const ids = byLevel.get(sign * d)!;
      const inputRank = new Map(ids.map((id, i) => [id, i]));
      const pull = new Map(
        ids.map((id) => {
          const ranks = [...adjacency.get(id)!].filter((n) => inner.has(n)).map((n) => inner.get(n)!);
          return [id, ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : 0];
        }),
      );
      ids.sort((a, b) => pull.get(a)! - pull.get(b)! || inputRank.get(a)! - inputRank.get(b)!);
    }
  }

  let links = 0;
  for (const neighbours of adjacency.values()) links += neighbours.size;

  return {
    byLevel,
    levels,
    parent,
    links: links / 2,
    group: new Map(nodes.map((n) => [n.id, n.group])),
    labelWidth: new Map(nodes.map((n) => [n.id, textWidth(n.label ?? n.id)])),
  };
}

type Draft = Pick<LayoutPlan, "direction" | "positions" | "labels" | "bussed" | "width" | "height">;

function inColumns(scene: Scene, maxRows: number): Draft {
  const positions = new Map<string, { x: number; y: number }>();
  const labels = new Map<string, LabelSide>();
  const bussed = new Set<string>();
  let half = 0;
  /** One line of nodes at `x`. `corridor`: leave y = 0 free between two rows. */
  const stack = (
    ids: string[], x: number, pitch: number, side: LabelSide, grouped: boolean, corridor: boolean,
  ) => {
    const ys: number[] = [];
    let y = 0;
    ids.forEach((id, i) => {
      if (i > 0) {
        y += pitch + (grouped && scene.group.get(id) !== scene.group.get(ids[i - 1]) ? GROUP_GAP : 0);
      }
      ys.push(y);
    });
    let shift = -y / 2;
    if (corridor) {
      // Move the line so the gap between two rows nearest its middle is at 0.
      let gap = ys.length > 1 ? Infinity : shift + pitch / 2;
      for (let i = 0; i + 1 < ys.length; i++) {
        const mid = (ys[i] + ys[i + 1]) / 2 + shift;
        if (Math.abs(mid) < Math.abs(gap)) gap = mid;
      }
      shift -= gap;
    }
    ids.forEach((id, i) => {
      positions.set(id, { x, y: ys[i] + shift });
      labels.set(id, side);
      half = Math.max(half, Math.abs(ys[i] + shift));
    });
  };

  const roots = scene.byLevel.get(0) ?? [];
  stack(roots, 0, ROOT_ROW, "bottom", false, false);
  const rootHalf = Math.max(NODE, ...roots.map((id) => scene.labelWidth.get(id)! / 2 + 8));
  // The corridor is at the height of the root, so it only exists for one root.
  const single = roots.length === 1;

  const extend = (sign: 1 | -1): number => {
    let x = 0;
    let gap = SPOKE;
    let reach = rootHalf;
    for (let d = 1; scene.byLevel.has(sign * d); d++) {
      const ids = scene.byLevel.get(sign * d)!;
      const lines = Math.max(1, Math.ceil(ids.length / maxRows));
      const per = Math.ceil(ids.length / lines);
      const bus = single && d === 1 && lines > 1;
      const label = Math.max(...ids.map((id) => scene.labelWidth.get(id)!)) + LABEL_PAD;
      const pitch = label + (bus ? BUS_LANE : 0);
      x += gap;
      for (let c = 0; c < lines; c++) {
        const line = ids.slice(c * per, (c + 1) * per);
        // A single root with one hop: its neighbours are sorted by class, so
        // a little air between the classes makes the groups visible.
        stack(line, sign * (x + c * pitch), ROW, sign > 0 ? "right" : "left", single && d === 1, bus);
        if (bus && c > 0) for (const id of line) bussed.add(id);
      }
      x += (lines - 1) * pitch;
      reach = x + label;
      gap = label + LAYER_GAP;
    }
    return reach;
  };

  const width = extend(1) + extend(-1);
  return { direction: "columns", positions, labels, bussed, width, height: 2 * half + NODE + LABEL_BELOW };
}

function stacked(scene: Scene): Draft {
  const positions = new Map<string, { x: number; y: number }>();
  const labels = new Map<string, LabelSide>();
  let tallest = 1;
  let left = 0;
  let right = 0;
  for (const [level, ids] of scene.byLevel) {
    const span = (ids.length - 1) * STACK_Y;
    ids.forEach((id, i) => {
      positions.set(id, { x: level * STACK_X, y: i * STACK_Y - span / 2 });
      labels.set(id, "bottom");
    });
    tallest = Math.max(tallest, ids.length);
    left = Math.min(left, level);
    right = Math.max(right, level);
  }
  return {
    direction: "stacked",
    positions,
    labels,
    bussed: new Set(),
    width: (right - left + 1) * STACK_X,
    height: (tallest - 1) * STACK_Y + NODE + LABEL_BELOW + 16,
  };
}

/** One root and no node with a second way to it: the graph can be read as a list. */
function isTree(scene: Scene): boolean {
  return (scene.byLevel.get(0)?.length ?? 0) === 1 && scene.links === scene.levels.size - 1;
}

/** An indented list: every node on a row of its own under the node it hangs
 *  off, its label beside it. Only for a tree — any other edge would have to
 *  cross the rows. */
function outline(scene: Scene): Draft {
  const positions = new Map<string, { x: number; y: number }>();
  const labels = new Map<string, LabelSide>();
  const children = new Map<string, string[]>();
  // Layer order within a parent: what points at it first, then what it points at.
  const levels = [...scene.byLevel.keys()].sort((a, b) => a - b);
  for (const level of levels) {
    for (const id of scene.byLevel.get(level)!) {
      const up = scene.parent.get(id);
      if (up === undefined) continue;
      if (!children.has(up)) children.set(up, []);
      children.get(up)!.push(id);
    }
  }
  let row = 0;
  let width = 0;
  const place = (id: string, depth: number) => {
    // The root is larger: its first child sits a little lower.
    const y = row === 0 ? 0 : row * OUTLINE_ROW + (OUTLINE_ROOT - NODE / 2);
    positions.set(id, { x: depth * INDENT, y });
    labels.set(id, "right");
    width = Math.max(width, depth * INDENT + OUTLINE_LABEL + scene.labelWidth.get(id)!);
    row++;
    for (const child of children.get(id) ?? []) place(child, depth + 1);
  };
  place(scene.byLevel.get(0)![0], 0);
  return {
    direction: "outline",
    positions,
    labels,
    bussed: new Set(),
    width: OUTLINE_ROOT + width + OUTLINE_NOTE,
    height: (row - 1) * OUTLINE_ROW + 2 * OUTLINE_ROOT + 8,
  };
}

/** Lay out `nodes` around `roots` for a canvas of the given size (in CSS pixels). */
export function layoutNeighbourhood(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  roots: readonly string[],
  viewport: { width: number; height: number },
): LayoutPlan {
  const scene = buildScene(nodes, edges, roots);
  // A canvas that has not been measured yet (or a test DOM) still gets a plan.
  const width = viewport.width > 0 ? viewport.width : 800;
  const height = viewport.height > 0 ? viewport.height : 480;

  let best: Draft | null = null;
  let bestScore = -1;
  const consider = (draft: Draft) => {
    const scale = Math.min(width / draft.width, height / draft.height, MAX_SCALE);
    const score = scale * HANDICAP[draft.direction];
    if (score > bestScore + 1e-9) {
      best = draft;
      bestScore = score;
    }
  };
  for (const wrap of COLUMN_WRAPS) consider(inColumns(scene, wrap));
  consider(stacked(scene));
  if (isTree(scene)) consider(outline(scene));

  return { ...(best ?? inColumns(scene, COLUMN_WRAPS[0])), levels: scene.levels };
}
