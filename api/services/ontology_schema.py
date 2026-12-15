"""The ontology as it is declared: every class with its properties, every
relationship type with the classes it joins. For the schema page.

Two declarations make up the schema, and this module joins them by field name:

* `ontology/registry.py` — the classes, the relationships and the record field
  each relationship is derived from
* `data/schemas.py` — the fields of one record of each class

Nothing here asks the graph. It says what the loader writes for a record, not
how many records are loaded (`/api/ontology/schema` and `/ops/stores` count
those). `tests/test_ontology_schema.py` runs the loader against generated rows
and fails when a storage stated here is not what the loader wrote.
"""
from __future__ import annotations

import json
import types
from datetime import date
from functools import lru_cache
from typing import Any, Dict, List, Literal, Optional, Set, Tuple, Type, Union, get_args, get_origin

from pydantic import BaseModel
from pydantic.fields import FieldInfo

import data.schemas as models
from ontology import registry as reg

# How the loader keeps a record field (data/load.py):
#   node         a scalar, written as a node property when it has a value
#   node_joined  a list of scalars, written as one ';'-joined node property
#   edge         becomes relationships only; the node does not carry it
#   dropped      the loader does not write it at all
FieldStorage = Literal["node", "node_joined", "edge", "dropped"]

# `X | None` annotations are `types.UnionType` from Python 3.10 on.
_UNIONS = tuple(t for t in (Union, getattr(types, "UnionType", None)) if t is not None)

_SCALARS: Dict[Any, str] = {
    str: "string", int: "integer", float: "number", bool: "boolean", date: "date",
}


class FieldRef(BaseModel):
    """A relationship the loader derives from this field."""

    rel: str
    target: str  # the class at the other end
    outgoing: bool  # (this class)-[:rel]->(target) when true, the reverse when false
    loaded: bool


class ClassField(BaseModel):
    name: str
    type: str  # string, integer, number, boolean, date, list[string], list[ProductIngredient], …
    values: List[str] = []  # allowed values of an enumerated field
    required: bool
    default: Optional[str] = None
    identifier: bool  # the business key of the node
    storage: FieldStorage
    # Written by the loader, not held by the record (is_spine, operator_name_ko).
    added_by_loader: bool = False
    note: Optional[str] = None
    refs: List[FieldRef] = []


class OntologyClass(BaseModel):
    label: str
    ko: str
    domain: str
    entry: bool  # a traversal may start here
    loaded: bool  # false: declared, but the loader writes no node of it
    key: str
    name_field: str
    source: str
    fields: List[ClassField]


class RelationPair(BaseModel):
    """One `(source)-[:rel]->(target)`: `record.field` holds the id(s) of the
    other end, or `derived` says how the relationship is made."""

    source: str
    target: str
    record: str = ""
    field: str = ""
    derived: str = ""
    loaded: bool


class OntologyRelation(BaseModel):
    rel: str
    sources: List[str]
    targets: List[str]
    props: List[str]  # properties the loader writes on the relationship
    loaded: bool
    pairs: List[RelationPair]


class OntologySchema(BaseModel):
    class_count: int
    property_count: int
    relation_type_count: int
    relation_count: int  # (source, type, target) pairs; one type can join several
    entry_count: int
    classes: List[OntologyClass]
    relations: List[OntologyRelation]


def _describe(tp: Any) -> Tuple[str, List[str], bool]:
    """(type name, allowed values, is a list) of a field annotation."""
    origin = get_origin(tp)
    if origin in _UNIONS:
        args = [a for a in get_args(tp) if a is not type(None)]
        if len(args) == 1:  # Optional[X]: the row says whether a value is required
            return _describe(args[0])
        return " | ".join(_describe(a)[0] for a in args), [], False
    if origin is Literal:
        literals = get_args(tp)
        kinds = {type(v) for v in literals}
        name = _SCALARS.get(next(iter(kinds)), "string") if len(kinds) == 1 else "string"
        return name, [str(v) for v in literals], False
    if origin in (list, List):
        (inner,) = get_args(tp) or (Any,)
        name, values, _ = _describe(inner)
        return f"list[{name}]", values, True
    if isinstance(tp, type) and issubclass(tp, BaseModel):
        return tp.__name__, [], False
    return _SCALARS.get(tp, getattr(tp, "__name__", str(tp))), [], False


def _default(info: FieldInfo) -> Optional[str]:
    """A fixed default worth showing: not "no value" (None, an empty list or
    string) and not one a factory computes for each record."""
    if info.is_required() or info.default_factory is not None:
        return None
    if info.default in (None, "", []):
        return None
    if isinstance(info.default, str):
        return info.default
    return json.dumps(info.default, default=str)


def _refs(label: str, name: str) -> List[FieldRef]:
    out: List[FieldRef] = []
    for e in reg.EDGES:
        if e.record == label and e.field == name:
            outgoing = e.src == label
            out.append(FieldRef(
                rel=e.rel, target=e.dst if outgoing else e.src, outgoing=outgoing, loaded=e.loaded,
            ))
    return out


def _field(spec: reg.NodeSpec, name: str, info: FieldInfo) -> ClassField:
    type_name, values, is_list = _describe(info.annotation)
    storage: FieldStorage
    if not spec.loaded or name in spec.not_loaded:
        storage = "dropped"
    elif name in spec.edge_only:
        storage = "edge"
    elif is_list:
        storage = "node_joined"
    else:
        storage = "node"
    return ClassField(
        name=name,
        type=type_name,
        values=values,
        required=info.is_required(),
        default=_default(info),
        identifier=name == spec.key,
        storage=storage,
        refs=_refs(spec.label, name),
    )


def model_of(label: str) -> Type[BaseModel]:
    """The record model of a registry class (`NodeSpec.model` in data/schemas.py)."""
    spec = reg.node(label)
    if spec is None:
        raise KeyError(label)
    return getattr(models, spec.model)


def _class(spec: reg.NodeSpec) -> OntologyClass:
    fields = [_field(spec, n, info) for n, info in model_of(spec.label).model_fields.items()]
    fields += [
        ClassField(
            name=x.name, type=x.type, required=False, identifier=False,
            storage="node", added_by_loader=True, note=x.note_ko,
        )
        for x in spec.extra
    ]
    return OntologyClass(
        label=spec.label, ko=spec.ko, domain=spec.domain, entry=spec.entry, loaded=spec.loaded,
        key=spec.key, name_field=spec.name, source=spec.source, fields=fields,
    )


def _relation(rel: str) -> OntologyRelation:
    rules = reg.edges_of(rel)
    return OntologyRelation(
        rel=rel,
        sources=list(dict.fromkeys(e.src for e in rules)),
        targets=list(dict.fromkeys(e.dst for e in rules)),
        props=list(reg.edge_props(rel)),
        loaded=any(e.loaded for e in rules),
        pairs=[
            RelationPair(
                source=e.src, target=e.dst, record=e.record, field=e.field,
                derived=e.derived_ko, loaded=e.loaded,
            )
            for e in rules
        ],
    )


@lru_cache(maxsize=1)
def schema() -> OntologySchema:
    """The whole schema. Both declarations are import-time constants, so it is built once."""
    classes = [_class(n) for n in reg.NODES]
    rel_types = reg.rel_types()
    return OntologySchema(
        class_count=len(classes),
        property_count=sum(len(c.fields) for c in classes),
        relation_type_count=len(rel_types),
        relation_count=len(reg.EDGES),
        entry_count=len(reg.entry_labels()),
        classes=classes,
        relations=[_relation(r) for r in rel_types],
    )


@lru_cache(maxsize=1)
def node_properties() -> Dict[str, Set[str]]:
    """Properties a node of each class can carry: what a saved query may read.

    A field kept only as relationships, or dropped, is not a node property, so
    `t.member_id` on a Transaction is reported instead of silently matching
    nothing.
    """
    return {
        c.label: {f.name for f in c.fields if f.storage in ("node", "node_joined")}
        for c in schema().classes
    }


def queryable_properties() -> Dict[str, Set[str]]:
    """`node_properties()`, plus every declared field of a class the loader
    does not write. Such a class has no node properties yet, so a query over it
    is told "no data loaded" (`not_loaded`) once, not "unknown property" for
    each field it names."""
    props = node_properties()
    for c in schema().classes:
        if not c.loaded:
            props[c.label] = {f.name for f in c.fields}
    return props
