'use client';

// "Latest request wins" for pages that load on a form submit, a sample chip or
// a persona change (match, safety, substitute, price, the dashboards and maps).
// Their controls stay enabled while a request is in flight, so two requests can
// overlap; without a token the slower one — possibly the older — would
// overwrite the newer result and clear its loading state.

import { useCallback, useEffect, useRef } from 'react';

/** Returns `begin()`. Call it when a request starts; the function it returns is
 *  true only while that request is still the newest one and the page is mounted.
 *  Check it before every state update that follows an `await`. */
export function useLatestRequest(): () => () => boolean {
  const idRef = useRef(0);
  // Unmount invalidates whatever is in flight (no state updates afterwards).
  useEffect(() => () => { idRef.current += 1; }, []);
  return useCallback(() => {
    const id = ++idRef.current;
    return () => idRef.current === id;
  }, []);
}
