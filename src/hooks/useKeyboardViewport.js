import { useEffect, useState } from 'react';

/**
 * The part of the screen above the on-screen keyboard (iOS Safari / home-screen
 * app). iOS keeps a `position: fixed; inset: 0` screen at full height when the
 * keyboard opens, which left a white gap between the message box and the
 * keyboard. While the keyboard is up this returns { open: true, height, top }
 * to size the screen to what is actually visible; otherwise { open: false }.
 */
export function useKeyboardViewport(enabled = true) {
  const [state, setState] = useState({ open: false, height: 0, top: 0 });
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!enabled || !vv) return undefined;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // More than ~120px hidden at the bottom: the keyboard (not just the
        // browser's toolbars) is on screen.
        const open = window.innerHeight - vv.height > 120;
        setState((prev) => {
          const next = open
            ? { open: true, height: Math.round(vv.height), top: Math.round(vv.offsetTop) }
            : { open: false, height: 0, top: 0 };
          return prev.open === next.open && prev.height === next.height && prev.top === next.top ? prev : next;
        });
      });
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [enabled]);
  return state;
}
