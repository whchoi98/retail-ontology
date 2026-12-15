"""The web UI stays on the design system (see web/CLAUDE.md "Design system").

web/tailwind.config.ts replaces the stock Tailwind palette, so a stock palette
class compiles to nothing and the element silently loses its colour. The scan
(scripts/check_web_design_tokens.py) fails on those and on the other habits the
redesign removed: gradients, tracked uppercase labels, heavy weights, looping
animation, emoji used as icons.
"""
from __future__ import annotations

import importlib.util
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]

_spec = importlib.util.spec_from_file_location("check_web_design_tokens", ROOT / "scripts/check_web_design_tokens.py")
checker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(checker)


def test_web_source_has_no_off_system_styling():
    findings = checker.scan()
    assert not findings, "\n" + "\n".join(str(f) for f in findings[:40])


def test_scan_catches_what_it_is_meant_to(tmp_path):
    """Guards the scan itself: a rule that stops matching would pass silently."""
    bad = tmp_path / "bad.tsx"
    bad.write_text(
        "\n".join([
            '<div className="bg-slate-900 text-emerald-300" />',
            '<div className="bg-gradient-to-r from-ink-900 to-ink-800" />',
            '<span className="uppercase tracking-wider font-bold italic" />',
            '<span className="text-[11px] transition-all animate-pulse dark:bg-ink-900" />',
            '<button className="transition hover:bg-ink-800" />',
            "import { Sparkles } from 'lucide-react';",
            "const label = '\U0001F527 tool';",
        ]),
        encoding="utf-8",
    )
    rules = {f.rule.split(" (")[0] for f in checker.scan([bad])}
    assert rules == {
        "palette colour", "gradient", "uppercase / tracked label", "weight above medium", "italic",
        "catch-all transition", "looping animation", "arbitrary text size", "dark: variant",
        "Sparkles icon", "emoji / symbol glyph",
    }


def test_scan_accepts_token_classes(tmp_path):
    good = tmp_path / "good.tsx"
    good.write_text(
        '<button className="btn btn-primary text-ink-100 bg-ink-900 border-ink-700 text-accent-400 '
        'text-2xs font-medium transition-colors text-bad" style={{ transition: "opacity 150ms" }} />',
        encoding="utf-8",
    )
    assert checker.scan([good]) == []


def test_tailwind_config_replaces_the_stock_palette():
    """`theme.colors` (not `theme.extend.colors`) is what makes stock classes inert."""
    config = (ROOT / "web/tailwind.config.ts").read_text(encoding="utf-8")
    theme = config[config.index("theme:"):]
    assert re.search(r"theme:\s*\{\s*(?://[^\n]*\n\s*)*colors:", theme), "colors must sit directly under theme"
    for token in ("ink:", "accent:", "ok:", "warn:", "bad:"):
        assert token in theme, token
