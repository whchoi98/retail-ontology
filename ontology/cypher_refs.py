"""What an openCypher query refers to, read statically.

`parse()` pulls the node labels, relationship types, directed
`(Src)-[:REL]->(Dst)` patterns and property reads out of a query with regular
expressions: no Cypher engine, no graph. `check()` compares them with
`ontology/registry.py`.

Two consumers share this one reader:

* `tests/test_graph_contract.py` — every query the API ships may only touch
  what the registry declares and the loader writes.
* the API at runtime — a competency question or a metric saved by a user is
  checked the same way before it is stored or run
  (`api/services/cypher_guard.py`), and the names it uses are what link it to
  the ontology.

It is a reader of the patterns people write in practice, not a parser of the
language: an unlabeled or undirected pattern is skipped, never guessed at.
"""
from __future__ import annotations

import itertools
import re
from dataclasses import dataclass, field
from typing import Dict, List, Mapping, Optional, Set, Tuple

from ontology import registry as reg

_IDENT = r"[A-Za-z_]\w*"
_MAP = r"\{[^{}]*\}"


def _node(p: str) -> str:
    """`(var:Label:Other {k: v})` with named groups <p>v / <p>l / <p>m."""
    return (
        r"\(\s*(?P<" + p + r"v>" + _IDENT + r")?\s*"
        r"(?P<" + p + r"l>(?::\s*`?" + _IDENT + r"`?\s*)*)"
        r"(?P<" + p + r"m>" + _MAP + r")?\s*\)"
    )


_REL = (
    r"(?P<lt><)?-\[\s*(?P<rv>" + _IDENT + r")?\s*"
    r"(?::\s*(?P<rt>`?" + _IDENT + r"`?(?:\s*\|\s*:?`?" + _IDENT + r"`?)*))?"
    r"\s*(?P<rm>" + _MAP + r")?[^\]]*\]-(?P<gt>>)?"
)
NODE_RE = re.compile(_node("a"))
REL_RE = re.compile(_REL)
TRIPLE_RE = re.compile(r"(?=" + _node("a") + r"\s*" + _REL + r"\s*" + _node("b") + r")")
MAP_KEY_RE = re.compile(r"(" + _IDENT + r")\s*:")
_PROP_RE = re.compile(rf"(?<![\w$.])({_IDENT})\.({_IDENT})\b")
_PARAM_RE = re.compile(rf"\$({_IDENT})")
_STRING_RE = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"")


def _labels(group: Optional[str]) -> List[str]:
    return re.findall(_IDENT, (group or "").replace("`", ""))


@dataclass
class CypherRefs:
    labels: Set[str] = field(default_factory=set)
    rels: Set[str] = field(default_factory=set)
    var_label: Dict[str, Set[str]] = field(default_factory=dict)
    var_rel: Dict[str, Set[str]] = field(default_factory=dict)
    triples: Set[Tuple[str, str, str]] = field(default_factory=set)  # (src, rel, dst)
    # (labels the variable or pattern carries, prop): one read, any label may hold it
    node_props: Set[Tuple[Tuple[str, ...], str]] = field(default_factory=set)
    rel_props: Set[Tuple[str, str]] = field(default_factory=set)  # (rel, prop)


def parse(text: str) -> CypherRefs:
    refs = CypherRefs()
    # A literal can hold anything, `(a:Fake)` included: read the query without them.
    text = _STRING_RE.sub("''", text)
    for m in NODE_RE.finditer(text):
        lbls = _labels(m.group("al"))
        refs.labels.update(lbls)
        if m.group("av") and lbls:
            refs.var_label.setdefault(m.group("av"), set()).update(lbls)
        if lbls:
            for key in MAP_KEY_RE.findall(m.group("am") or ""):
                refs.node_props.add((tuple(sorted(lbls)), key))
    for m in REL_RE.finditer(text):
        types = _labels(m.group("rt"))
        refs.rels.update(types)
        if m.group("rv") and types:
            refs.var_rel.setdefault(m.group("rv"), set()).update(types)
        for key in MAP_KEY_RE.findall(m.group("rm") or ""):
            for t in types:
                refs.rel_props.add((t, key))
    for m in TRIPLE_RE.finditer(text):
        a_lbls = _labels(m.group("al")) or sorted(refs.var_label.get(m.group("av") or "", ()))
        b_lbls = _labels(m.group("bl")) or sorted(refs.var_label.get(m.group("bv") or "", ()))
        types = _labels(m.group("rt"))
        if not (a_lbls and b_lbls and types) or bool(m.group("lt")) == bool(m.group("gt")):
            continue  # unlabeled end, untyped or undirected: nothing to check
        if m.group("lt"):
            a_lbls, b_lbls = b_lbls, a_lbls
        for a, t, b in itertools.product(a_lbls, types, b_lbls):
            refs.triples.add((a, t, b))
    for m in _PROP_RE.finditer(text):
        var, prop = m.groups()
        if var in refs.var_label:
            refs.node_props.add((tuple(sorted(refs.var_label[var])), prop))
        for rel in refs.var_rel.get(var, ()):
            refs.rel_props.add((rel, prop))
    return refs


def params(text: str) -> List[str]:
    """`$name` parameters a query takes, in order of first use (string literals skipped)."""
    seen: Dict[str, None] = {}
    for name in _PARAM_RE.findall(_STRING_RE.sub("''", text)):
        seen.setdefault(name)
    return list(seen)


@dataclass
class RegistryCheck:
    """Names a query uses that the registry does not declare. Empty lists mean
    it is answerable in shape; whether the data answers it is a separate
    question (run it)."""

    unknown_labels: List[str] = field(default_factory=list)
    unknown_rels: List[str] = field(default_factory=list)
    bad_patterns: List[str] = field(default_factory=list)
    unknown_rel_props: List[str] = field(default_factory=list)
    unknown_props: List[str] = field(default_factory=list)
    # Declared, but the loader writes no node or relationship of it.
    not_loaded: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not (
            self.unknown_labels or self.unknown_rels or self.bad_patterns
            or self.unknown_rel_props or self.unknown_props
        )


def declared_triples() -> Set[Tuple[str, str, str]]:
    return {e.triple for e in reg.EDGES}


def check(refs: CypherRefs, node_props: Optional[Mapping[str, Set[str]]] = None) -> RegistryCheck:
    """Compare what a query names with the registry.

    `node_props` maps a label to the properties its nodes carry
    (`api/services/ontology_schema.queryable_properties()`); without it property
    reads on nodes are not checked. A variable that carries two labels in one
    query (`(a:Product) … (a:Brand)`) passes when any of them has the property.
    """
    known_labels = set(reg.labels())
    known_rels = set(reg.rel_types())
    declared = declared_triples()
    out = RegistryCheck(
        unknown_labels=sorted(refs.labels - known_labels),
        unknown_rels=sorted(refs.rels - known_rels),
    )
    for src, rel, dst in sorted(refs.triples):
        # A pattern over an unknown name is already reported above.
        if {src, dst} <= known_labels and rel in known_rels and (src, rel, dst) not in declared:
            out.bad_patterns.append(f"({src})-[:{rel}]->({dst})")
    for rel, prop in sorted(refs.rel_props):
        if rel in known_rels and prop not in reg.edge_props(rel):
            out.unknown_rel_props.append(f"{rel}.{prop}")
    if node_props is not None:
        for lbls, prop in sorted(refs.node_props):
            known = [lbl for lbl in lbls if lbl in known_labels]
            if known and not any(prop in node_props.get(lbl, set()) for lbl in known):
                out.unknown_props.append(f"{known[0]}.{prop}")
    out.not_loaded = sorted(
        {n.label for n in reg.NODES if not n.loaded and n.label in refs.labels}
        | {e.rel for e in reg.EDGES if not e.loaded and e.rel in refs.rels
           and all(not o.loaded for o in reg.edges_of(e.rel))}
    )
    return out
