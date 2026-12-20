/**
 * dm-wordmark.js — FX `--dm-fx-wordmark` (fit-text): a WORDMARK set in the
 * kit's display font fills its container's width (chrome footers, F1).
 * Single source of truth for both surfaces (storefront `<script src>` in
 * dm-head.liquid + dm-cart-drawer.liquid; editor via
 * `canvas/runtime-scripts.ts`).
 *
 * The CSS does the fitting (dm-theme.css § FX wordmark):
 *   font-size: calc(100cqi / var(--dm-fit-ratio, <estimate>))
 * on a Text that is `width: max-content; white-space: nowrap`, inside the
 * marked Group (an inline-size container). The one thing CSS can't know is
 * the RATIO — how many font-sizes wide the word is in this font — so this
 * measures it: ratio = the Text's own width ÷ its font-size, written to
 * `--dm-fit-ratio` on the Text. The width is then exactly 100cqi.
 *
 * Re-measures through a ResizeObserver on each Text, which fires for every
 * cause that changes the word's width — the copy (the canvas edits it in
 * place), the web font arriving, a kit font swap — before paint, so the
 * corrected size is the first one painted. A container resize needs no
 * script at all: the ratio doesn't change, `cqi` does.
 *
 * A Logo in the same Group needs no measuring (its SVG / image carries its
 * own aspect ratio), so it is pure CSS. Without this script (a theme page
 * that doesn't load it) the CSS estimate stands: close, never overflowing
 * (the container clips inline overflow).
 *
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmWordmarkInit) return;
  window.__dmWordmarkInit = true;
  if (typeof ResizeObserver === 'undefined') return;

  var SELECTOR = '[style*="--dm-fx-wordmark"] [data-text-type]';
  var seen = typeof WeakSet === 'function' ? new WeakSet() : null;

  function fit(el, width) {
    var size = parseFloat(window.getComputedStyle(el).fontSize);
    if (!size || !width) return;
    var ratio = width / size;
    var current = parseFloat(el.style.getPropertyValue('--dm-fit-ratio'));
    // Converged (or a sub-pixel wobble): leave it, or the observer loops.
    if (current && Math.abs(ratio - current) / current < 0.002) return;
    el.style.setProperty('--dm-fit-ratio', ratio.toFixed(4));
  }

  var observer = new ResizeObserver(function (entries) {
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var box = e.borderBoxSize && e.borderBoxSize[0];
      fit(e.target, box ? box.inlineSize : e.target.getBoundingClientRect().width);
    }
  });

  function scan(root) {
    var list = (root || document).querySelectorAll(SELECTOR);
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (seen) {
        if (seen.has(el)) continue;
        seen.add(el);
      }
      observer.observe(el);
    }
  }

  function start() {
    scan(document);
    // New wordmarks: the canvas re-renders, a section is added, Shopify's
    // section rendering swaps markup. One scan per frame, in the frame's rAF:
    // the observer's first callback then runs after that frame's layout and
    // before its paint, so a new wordmark is never painted at the estimate.
    var pending = false;
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      window.requestAnimationFrame(function () {
        pending = false;
        scan(document);
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
