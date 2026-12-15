'use client';

// PersonaContext — global "active persona" for the demo. PersonaSwitch (top
// right of every page) writes; scenario pages read. Backed by localStorage so
// the choice survives a reload, and kept in step across same-origin documents
// (another tab) through the `storage` event.
//
// With 45 personas the demo flow is "pick 임산부, then click through the
// scenarios", so the persona belongs to the shell, not to each page.

import { createContext, useContext, useEffect, useState } from 'react';

const STORAGE_KEY = 'ontology-retail.active-persona';

export type ActivePersona = {
  id: string;
  label: string;
} | null;

type Ctx = {
  active: ActivePersona;
  setActive: (p: ActivePersona) => void;
  /**
   * Counts the persona changes made in this document: the stored choice applied
   * on mount and every setActive that names another persona (or clears it). A
   * change followed from another tab (`storage` event) moves `active` but is
   * not counted. The chat surfaces start a new conversation on this, not on
   * `active`, so a switch made elsewhere never clears a conversation here.
   */
  ownSwitches: number;
};

const PersonaCtx = createContext<Ctx | null>(null);

/** A stored value is only trusted if it has the shape this file writes. */
function parsePersona(raw: string | null): ActivePersona {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object') {
      const { id, label } = v as { id?: unknown; label?: unknown };
      if (typeof id === 'string' && id && typeof label === 'string') return { id, label };
    }
  } catch {
    // not JSON — treated as no persona
  }
  return null;
}

type PersonaState = { active: ActivePersona; ownSwitches: number };

export function PersonaProvider({ children }: { children: React.ReactNode }) {
  // One object: `active` and `ownSwitches` always change in the same render.
  const [state, setState] = useState<PersonaState>({ active: null, ownSwitches: 0 });

  const switchHere = (p: ActivePersona) =>
    setState((s) => (s.active?.id === p?.id ? s : { active: p, ownSwitches: s.ownSwitches + 1 }));

  // Hydrate from localStorage on mount (client-only — SSR-safe).
  useEffect(() => {
    try {
      const stored = parsePersona(localStorage.getItem(STORAGE_KEY));
      if (stored) switchHere(stored);
    } catch {
      // localStorage disabled — stay on "no active persona"
    }
  }, []);

  // Follow a persona change made in another document of this origin. The
  // `storage` event never fires in the document that wrote the value, so this
  // cannot loop with setActive below.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      const next = parsePersona(e.newValue);
      setState((s) => (s.active?.id === next?.id ? s : { ...s, active: next }));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setActive = (p: ActivePersona) => {
    switchHere(p);
    try {
      if (p) localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // localStorage may be disabled in some browser modes; silent fallback
    }
  };

  return (
    <PersonaCtx.Provider value={{ active: state.active, setActive, ownSwitches: state.ownSwitches }}>
      {children}
    </PersonaCtx.Provider>
  );
}

export function useActivePersona(): Ctx {
  const v = useContext(PersonaCtx);
  if (!v) throw new Error('useActivePersona must be used within <PersonaProvider>');
  return v;
}
