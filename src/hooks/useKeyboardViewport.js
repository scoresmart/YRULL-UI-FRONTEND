import { useEffect, useState } from 'react';

/**
 * The part of the screen above the on-screen keyboard (iOS Safari / home-screen
 * app), for a full-screen chat that should sit on the keyboard like WhatsApp.
 *
 * iOS doesn't shrink the page for the keyboard: it scrolls the page and pans
 * the visible area instead, so a `position: fixed; inset: 0` chat slid up
 * (header off screen) and left a gap above the keyboard. While `enabled`, the
 * page itself is locked so iOS can't scroll it, any scroll it does is undone,
 * and this returns { open, height, top } of the visible area to size the chat
 * to. `?kbdebug=1` in the URL shows the numbers on screen.
 */
export function useKeyboardViewport(enabled = true) {
  const [state, setState] = useState({ open: false, height: 0, top: 0, debug: '' });
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!enabled || !vv) return undefined;
    const debug = /[?&]kbdebug=1/.test(window.location.search);

    // Lock the page under the chat so iOS has nothing to scroll.
    const html = document.documentElement;
    const body = document.body;
    const saved = {
      htmlOverflow: html.style.overflow,
      bodyOverflow: body.style.overflow,
      bodyOverscroll: body.style.overscrollBehavior,
    };
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // iOS scrolls the page to show the focused box; put it back.
        if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
        // More than ~120px hidden at the bottom: the keyboard is on screen.
        const open = window.innerHeight - vv.height > 120;
        const next = open
          ? { open: true, height: Math.round(vv.height), top: Math.max(0, Math.round(vv.offsetTop)) }
          : { open: false, height: 0, top: 0 };
        next.debug = debug
          ? `inner ${window.innerHeight} vv ${Math.round(vv.height)} off ${Math.round(vv.offsetTop)} sy ${Math.round(window.scrollY)}`
          : '';
        setState((prev) =>
          prev.open === next.open && prev.height === next.height && prev.top === next.top && prev.debug === next.debug
            ? prev
            : next,
        );
      });
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('focusin', update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('scroll', update);
      window.removeEventListener('focusin', update);
      html.style.overflow = saved.htmlOverflow;
      body.style.overflow = saved.bodyOverflow;
      body.style.overscrollBehavior = saved.bodyOverscroll;
    };
  }, [enabled]);
  return state;
}
