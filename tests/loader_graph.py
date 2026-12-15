"""The graph the loader writes, held in memory.

`data/load.py` talks to Neptune one statement at a time. Its statements come in
a handful of shapes (MERGE a node by key, MATCH nodes by key then MERGE a
relationship, two derivations), so a small reader of those shapes is enough to
replay the load without a graph database. Tests use the result to hold the
ontology's rules (`ontology/rules.py`) against the generated dataset.

A statement of a shape this reader does not know raises `UnknownStatement`:
when the loader changes, the replay fails loudly instead of dropping edges.
"""
from __future__ import annotations

import collections
import json
import pathlib
import re
from typing import Any, Dict, List, Optional, Set, Tuple
from unittest import mock

import data.load as loader

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data/output"

_CLAUSE = re.compile(r"\b(MERGE|MATCH|WITH|SET|RETURN)\b")
_NODE = re.compile(r"\((\w+):(\w+)\s*\{(\w+):\s*\$(\w+)\}\)")
_EDGE = re.compile(r"\((\w+)\)-\[\w*:(\w+)\s*(?:\{(\w+):\s*\$(\w+)\})?\]->\((\w+)\)")
_SET_MAP = re.compile(r"(\w+)\s*\+=\s*\$(\w+)")
_SET_COALESCE = re.compile(r"(\w+)\.(\w+)\s*=\s*coalesce\(\1\.\2,\s*\$(\w+)\)")
_SET_TRUE = re.compile(r"(\w+)\.(\w+)\s*=\s*true")
_SET_PARAM = re.compile(r"(\w+)\.(\w+)\s*=\s*\$(\w+)")


class UnknownStatement(AssertionError):
    pass


class LoadedGraph:
    """`nodes[label][key value]` is the node's properties;
    `edges[(rel, src label, dst label)]` is a list of `(src key, dst key)`."""

    def __init__(self) -> None:
        self.nodes: Dict[str, Dict[str, Dict[str, Any]]] = collections.defaultdict(dict)
        self.edges: Dict[Tuple[str, str, str], List[Tuple[str, str]]] = collections.defaultdict(list)
        self._seen: Set[Tuple[str, str, str, str, str, Any]] = set()

    def add_edge(self, rel: str, src: Tuple[str, str], dst: Tuple[str, str], key: Any = None) -> None:
        mark = (rel, src[0], src[1], dst[0], dst[1], key)
        if mark not in self._seen:  # MERGE: once per pattern
            self._seen.add(mark)
            self.edges[(rel, src[0], dst[0])].append((src[1], dst[1]))

    def out(self, rel: str, label: str, key: str) -> List[Tuple[str, str]]:
        """`(dst label, dst key)` of every `rel` edge leaving the node."""
        return [
            (dst_label, d) for (r, src_label, dst_label), rows in self.edges.items()
            if r == rel and src_label == label for s, d in rows if s == key
        ]

    # ── the loader's statements ──────────────────────────────────────────

    def execute(self, query: str, params: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        params = params or {}
        if "STARTS WITH 'psn_'" in query:
            return [
                {"pid": pid, "label": props.get("label_ko")}
                for pid, props in self.nodes["Persona"].items() if pid.startswith("psn_")
            ]
        if "MERGE (p)-[:AVAILABLE_IN]->(c)" in query:
            return [{"n": self._derive_available_in()}]

        parts = _CLAUSE.split(query)
        bound: Dict[str, Tuple[str, str]] = {}
        for head, body in zip(parts[1::2], parts[2::2]):
            if head == "MATCH":
                found = _NODE.findall(body)
                if not found:
                    raise UnknownStatement(query)
                for var, label, _, param in found:
                    key = params[param]
                    if key not in self.nodes[label]:
                        return []  # no row: the rest of the statement does nothing
                    bound[var] = (label, key)
            elif head == "MERGE":
                edge = _EDGE.search(body)
                if edge:
                    src, rel, _, prop_param, dst = edge.groups()
                    self.add_edge(rel, bound[src], bound[dst], params.get(prop_param) if prop_param else None)
                    continue
                found = _NODE.findall(body)
                if not found:
                    raise UnknownStatement(query)
                for var, label, key_prop, param in found:
                    key = params[param]
                    self.nodes[label].setdefault(key, {key_prop: key})
                    bound[var] = (label, key)
            elif head == "SET":
                self._set(body, bound, params, query)
        return []

    def _set(self, body: str, bound: Dict[str, Tuple[str, str]], params: Dict[str, Any], query: str) -> None:
        handled = False
        for var, param in _SET_MAP.findall(body):
            label, key = bound[var]
            self.nodes[label][key].update(params[param])
            handled = True
        for var, prop, param in _SET_COALESCE.findall(body):
            label, key = bound[var]
            self.nodes[label][key].setdefault(prop, params[param])
            handled = True
        for var, prop in _SET_TRUE.findall(body):
            label, key = bound[var]
            self.nodes[label][key][prop] = True
            handled = True
        for var, prop, param in _SET_PARAM.findall(body):
            if var in bound:
                label, key = bound[var]
                self.nodes[label][key][prop] = params[param]
            handled = True  # a relationship property: not kept
        if not handled:
            raise UnknownStatement(query)

    def _derive_available_in(self) -> int:
        """(Channel)-[:FULFILLED_BY]->(Warehouse)<-[:HELD_AT]-(Inventory)-[:OF_SKU]->(Product)."""
        stocked: Dict[str, Set[str]] = collections.defaultdict(set)  # warehouse → skus
        held = dict(self.edges[("HELD_AT", "Inventory", "Warehouse")])
        for inv, sku in self.edges[("OF_SKU", "Inventory", "Product")]:
            if inv in held:
                stocked[held[inv]].add(sku)
        made = 0
        for channel, wh in self.edges[("FULFILLED_BY", "Channel", "Warehouse")]:
            for sku in stocked[wh]:
                before = len(self.edges[("AVAILABLE_IN", "Product", "Channel")])
                self.add_edge("AVAILABLE_IN", ("Product", sku), ("Channel", channel))
                made += len(self.edges[("AVAILABLE_IN", "Product", "Channel")]) - before
        return made


def _read(path: pathlib.Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    if path.suffix == ".ndjson":
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return json.loads(path.read_text(encoding="utf-8"))


def available() -> bool:
    """`data/output` is gitignored: the generated dataset may not be there."""
    return (OUTPUT / "products.ndjson").exists()


_cached: Optional[LoadedGraph] = None


def loaded_graph() -> LoadedGraph:
    """The generated dataset as the loader writes it (built once per process)."""
    global _cached
    if _cached is None:
        graph = LoadedGraph()
        with mock.patch.object(loader, "neptune_cypher", graph.execute), \
                mock.patch.object(loader, "load_jsonish", lambda path: _read(OUTPUT / path.name)):
            loader.load_neptune()
        _cached = graph
    return _cached
