#!/usr/bin/env python3
"""Scan the web UI source for styling the design system does not allow.

The Tailwind config (web/tailwind.config.ts) replaces the stock palette with
one neutral ramp (`ink`), one accent and three status colours, so a stock
palette class compiles to nothing and the element silently loses its colour.
This scan turns that silent failure, and the other habits the redesign removed,
into a list of file:line findings.

Usage:
    python3 scripts/check_web_design_tokens.py            # web/app, web/components, web/lib
    python3 scripts/check_web_design_tokens.py <path>...  # files or directories

Exit status is 1 when anything is found. tests/test_web_design_tokens.py runs
the same scan in CI.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Iterable, List, NamedTuple, Sequence

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIRS = ("web/app", "web/components", "web/lib")
EXTENSIONS = {".tsx", ".ts", ".css"}

_PALETTE = (
    "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|"
    "teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|brand"
)
_UTILITY = (
    "bg|text|border|ring|ring-offset|from|to|via|fill|stroke|divide|outline|"
    "shadow|decoration|placeholder|caret"
)

RULES: Sequence[tuple[str, re.Pattern[str]]] = (
    ("palette colour (use ink / accent / ok / warn / bad)",
     re.compile(rf"(?<![\w-])(?:{_UTILITY})-(?:{_PALETTE})-\d{{2,3}}")),
    ("gradient", re.compile(r"(?<![\w-])bg-gradient-|(?<![\w-])(?:from|via|to)-(?:ink|accent)-\d")),
    ("uppercase / tracked label", re.compile(r"(?<![\w-])uppercase(?![\w-])|(?<![\w-])tracking-(?:wide|wider|widest)")),
    ("weight above medium", re.compile(r"(?<![\w-])font-(?:semibold|bold|extrabold|black)(?![\w-])")),
    ("italic", re.compile(r"(?<![\w-])italic(?![\w-])")),
    ("catch-all transition (name the properties)",
     re.compile(r"(?<![\w-])transition-all(?![\w-])|(?<![\w-])transition(?=[\s'\"`}])")),
    ("looping animation (only .live-dot moves)", re.compile(r"(?<![\w-])animate-(?!none)")),
    ("arbitrary text size (use the type scale)", re.compile(r"(?<![\w-])text-\[\d+(?:\.\d+)?(?:px|rem)\]")),
    ("dark: variant (the UI has one theme)", re.compile(r"(?<![\w-])dark:")),
    ("Sparkles icon", re.compile(r"\bSparkles\b")),
    ("emoji / symbol glyph (use a lucide icon)",
     re.compile("[\U0001F000-\U0001FAFF☀-➿⬀-⯿️]")),
)

# `transition` as a CSS property name in a stylesheet or a style object is fine.
_CSS_TRANSITION = re.compile(r"transition\s*:")


class Finding(NamedTuple):
    path: Path
    line: int
    rule: str
    text: str

    def __str__(self) -> str:
        try:
            shown = self.path.relative_to(ROOT)
        except ValueError:
            shown = self.path
        return f"{shown}:{self.line}: {self.rule}: {self.text.strip()[:120]}"


def _files(paths: Iterable[Path]) -> List[Path]:
    out: List[Path] = []
    for p in paths:
        if p.is_dir():
            out.extend(f for f in sorted(p.rglob("*")) if f.suffix in EXTENSIONS and f.is_file())
        elif p.suffix in EXTENSIONS and p.is_file():
            out.append(p)
    return out


def scan(paths: Iterable[Path] | None = None) -> List[Finding]:
    targets = list(paths) if paths else [ROOT / d for d in DEFAULT_DIRS]
    findings: List[Finding] = []
    for path in _files(targets):
        is_css = path.suffix == ".css"
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            for rule, pattern in RULES:
                if not pattern.search(line):
                    continue
                if rule.startswith("catch-all transition") and (is_css or _CSS_TRANSITION.search(line)):
                    if "transition-all" not in line:
                        continue
                if is_css and rule.startswith(("italic", "uppercase")):
                    continue  # property values in the stylesheet (font-style: normal, …)
                findings.append(Finding(path, number, rule, line))
    return findings


def main(argv: Sequence[str]) -> int:
    findings = scan([Path(a).resolve() for a in argv] if argv else None)
    for f in findings:
        print(f)
    print(f"{len(findings)} finding(s)", file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
