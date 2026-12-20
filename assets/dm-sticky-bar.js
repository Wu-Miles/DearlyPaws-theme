/**
 * dm-sticky-bar.js — reveal-on-scroll for a bottom-fixed bar (the sticky
 * add-to-cart bar). Page-level scroll runtime, NOT a custom element: the bar
 * is a plain Section/Group marked with the `--dm-fx-reveal` effect var (set via
 * customStyles), so there's no host element to hang a class on. Mirrors the
 * shape of dm-sticky-header.js.
 *
 * Effect convention: `--dm-fx-<effect>: <mode>` marks an element; modifiers
 * (`--dm-fx-speed`, `--dm-fx-easing`) are shared knobs read by the CSS in
 * dm-theme.css. Here the CSS starts the bar hidden (translated below the fold)
 * and this runtime toggles `data-dm-fx-active` to reveal it.
 *
 * Behavior: the bar reveals once the page's PRIMARY add-to-cart button — the
 * in-flow buy box, which lives in the product hero — has scrolled ABOVE the
 * viewport, and hides again when it scrolls back into view. We observe exactly
 * ONE sentinel (the first `[data-button-action="add-to-cart"]` that is NOT
 * inside a reveal bar — the bar carries its own ATC), so a page with several
 * ATC buttons (a second hero, bundles, upsells) never flickers: those other
 * buttons are simply not observed.
 *
 * Surfaces:
 *  - Every surface — edit canvas, view-mode preview, storefront — reveals the
 *    same way: IntersectionObserver on the sentinel. The edit canvas used to
 *    force the bar visible, so in the builder it sat over the product hero's
 *    last lines from the first paint (2026-10-19). There it now shows once
 *    the hero has scrolled past, like on the storefront, and whenever the
 *    bar (or a node in it) is selected — the canvas styles force a selected
 *    bar open (`canvas-iframe-styles.ts`), so the Inspector never edits an
 *    invisible bar.
 *  - No in-flow ATC at all (isolated block-editor preview, non-product page):
 *    show the bar (nothing to anchor a reveal to). Not latched: the canvas
 *    portals sections in over several commits, so a later scan that finds
 *    the buy box hands the bar to the observer.
 *
 * Loaded byte-identically on both surfaces: editor via `?raw` import in
 * `canvas/runtime-scripts.ts`, storefront via `<script src>` in `dm-page.liquid`.
 */
(function () {
  if (window.__dmStickyBarInit) return;
  window.__dmStickyBarInit = true;

  var BAR = '[style*="--dm-fx-reveal"]';
  var ATC = '[data-button-action="add-to-cart"]';

  // The page keeps room for the bar under its last row (the footer's legal
  // line sat under it for good): the bar's height, re-read when it changes,
  // as `--dm-sticky-bar-h` on <html> (dm-theme.css § E13 reserves it). A bar
  // hidden on this breakpoint measures 0.
  // Measured ONCE per bar node, then only by its ResizeObserver (whose first
  // callback is the initial measure): `setup` runs on every <body> mutation
  // (each countdown tick), and an `offsetHeight` read there forced a layout of
  // the whole page every time (scroll freeze investigation, 2026-11-27).
  function reserve(bar) {
    if (bar._dmFxRo || bar._dmFxMeasured) return;
    var root = document.documentElement;
    var write = function () {
      root.style.setProperty("--dm-sticky-bar-h", (bar.isConnected ? bar.offsetHeight : 0) + "px");
    };
    if (window.ResizeObserver) {
      bar._dmFxRo = new ResizeObserver(write);
      bar._dmFxRo.observe(bar);
    } else {
      bar._dmFxMeasured = true;
      write();
    }
  }

  function setup(bar) {
    reserve(bar);
    // Already wired — unless the button it watches left the DOM. The canvas
    // and the preview re-render the tree (hydration, an edit), which REPLACES
    // the hero's add-to-cart node: an observer on the old node never fires
    // again, so the bar stayed hidden however far the page scrolled
    // (2026-10-19). Re-wire onto the live button.
    if (bar.dataset.dmFxInit) {
      if (bar._dmFxSentinel && bar._dmFxSentinel.isConnected) return;
      if (bar._dmFxIo) bar._dmFxIo.disconnect();
      delete bar.dataset.dmFxInit;
    }

    // Sentinel = the first add-to-cart button NOT inside a reveal bar. The bar
    // has its own ATC, so we skip any button whose ancestor is a reveal bar.
    var sentinel = null;
    var atcs = document.querySelectorAll(ATC);
    for (var i = 0; i < atcs.length; i++) {
      if (!atcs[i].closest(BAR)) {
        sentinel = atcs[i];
        break;
      }
    }

    // No in-flow buy button (non-product page / isolated preview) → just show
    // it, without latching: a later scan may still find the buy box.
    if (!sentinel) {
      bar.setAttribute("data-dm-fx-active", "");
      return;
    }
    bar.dataset.dmFxInit = "1";

    // Reveal once the sentinel's BOTTOM edge has scrolled above the viewport top
    // (`boundingClientRect.bottom <= 0`) — i.e. the buy box is behind us, not
    // merely off-screen below at the top of the page. threshold:0 fires on both
    // the exit-top and re-enter transitions, and the initial observe callback
    // sets the correct state if the page loads already scrolled.
    function apply(bottom) {
      if (bottom <= 0) bar.setAttribute("data-dm-fx-active", "");
      else bar.removeAttribute("data-dm-fx-active");
    }
    var io = new IntersectionObserver(
      function (entries) {
        for (var j = 0; j < entries.length; j++) apply(entries[j].boundingClientRect.bottom);
      },
      { threshold: 0 },
    );
    io.observe(sentinel);
    bar._dmFxIo = io;
    bar._dmFxSentinel = sentinel;
  }

  // An observer only reports CHANGES of intersection: a jump that carries the
  // buy box from below the fold to above it (or back) in one frame — an
  // instant "back to top", an anchor jump, scroll restoration — never
  // intersects, so the bar kept its old state (shown over the hero after a
  // jump to the top, 2026-10-20). One capture-phase scroll listener (inner
  // scrollers too: the preview scrolls `[data-canvas-root]`) re-reads every
  // wired bar's sentinel once per frame.
  var recheckQueued = false;
  function recheck() {
    recheckQueued = false;
    var bars = document.querySelectorAll(BAR);
    for (var i = 0; i < bars.length; i++) {
      var s = bars[i]._dmFxSentinel;
      if (!s || !s.isConnected) continue;
      if (s.getBoundingClientRect().bottom <= 0) bars[i].setAttribute("data-dm-fx-active", "");
      else bars[i].removeAttribute("data-dm-fx-active");
    }
  }
  document.addEventListener(
    "scroll",
    function () {
      if (recheckQueued) return;
      recheckQueued = true;
      window.requestAnimationFrame(recheck);
    },
    { capture: true, passive: true },
  );

  function scan() {
    var bars = document.querySelectorAll(BAR);
    for (var i = 0; i < bars.length; i++) setup(bars[i]);
  }

  function init() {
    scan();

    // The editor/view iframe portals the tree AFTER this script runs, and the
    // storefront can lazy-add sections — re-scan when <body> changes so a
    // late-mounted bar gets wired. Debounced to one rAF. A re-keyed bar loses
    // its `data-dm-fx-init` with the old DOM node, so it re-initialises cleanly.
    if (window.MutationObserver && document.body) {
      var scheduled = false;
      new MutationObserver(function () {
        if (scheduled) return;
        scheduled = true;
        window.requestAnimationFrame(function () {
          scheduled = false;
          scan();
        });
      }).observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
