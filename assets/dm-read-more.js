/**
 * dm-read-more.js — the `--dm-fx-readmore` FX marker (builder AGENTS.md § FX
 * effect markers). One file for both surfaces.
 *
 * A node marked `--dm-fx-readmore: toggle` is the "Read more" control for the
 * element right BEFORE it, which carries `--dm-fx-clamp: <lines>` (CSS clamps
 * it, dm-theme.css § Conversion parts). The control shows only while that
 * element is actually clamped (`data-dm-fx-active="true"`); a click expands
 * it (`data-dm-expanded` on the text) and retires the control. Nothing is
 * inserted or moved, so React's tree is untouched in the canvas.
 *
 * Review tile rows (system 4, `--dm-fx-foot: pin` on a review tile): the
 * tiles of one row (same list, same top) whose content differs by at most
 * one quote line stay as before, stretched with the author row on the foot
 * (`data-dm-fx-foot="pin"`); a row that differs more lets every tile hug its
 * content, tops aligned (`hug`, dm-theme.css § system 4 · R1).
 *
 * A shared rAF-throttled observer re-measures on resize and on DOM changes.
 * Plain ES2017, IIFE, idempotent.
 */
(function () {
  if (window.__dmReadMoreInit) return;
  window.__dmReadMoreInit = true;

  var queued = false;
  // A target is re-measured only when its width or its text changed: every
  // measure flips `data-dm-expanded` on and off, and measuring on every DOM
  // change (a countdown ticks each second) made each clamped text flicker an
  // attribute forever, which a click's real effect then hid in (mobile
  // review 2, 2026-11-23). Width + text is what decides the clamp.
  var seen = typeof WeakMap === "function" ? new WeakMap() : null;

  function measure() {
    queued = false;
    var toggles = document.querySelectorAll('[style*="--dm-fx-readmore"]');
    for (var i = 0; i < toggles.length; i++) {
      var t = toggles[i];
      var target = t.previousElementSibling;
      var clamped = false;
      if (target && !target.hasAttribute("data-dm-expanded")) {
        var key = target.clientWidth + "|" + (target.textContent || "").length;
        var last = seen && seen.get(target);
        if (last && last.key === key) {
          clamped = last.clamped;
        } else {
          // Compare the clamped box with the full text: Chrome's line-clamp
          // reports scrollHeight === clientHeight, so measure both ways.
          var shown = target.getBoundingClientRect().height;
          target.setAttribute("data-dm-expanded", "");
          var full = target.getBoundingClientRect().height;
          target.removeAttribute("data-dm-expanded");
          clamped = full > shown + 1;
          // A hidden target (width 0) is measured again once it shows.
          if (seen && target.clientWidth) seen.set(target, { key: key, clamped: clamped });
        }
      }
      var v = clamped ? "true" : "false";
      if (t.getAttribute("data-dm-fx-active") !== v) t.setAttribute("data-dm-fx-active", v);
      if (!t.hasAttribute("role")) {
        t.setAttribute("role", "button");
        t.setAttribute("tabindex", "0");
      }
    }
    feet();
  }

  // The tile's content height is its FIRST child (media + copy): it never
  // stretches, so pin / hug measure the same and the state cannot flip-flop.
  function feet() {
    var tiles = document.querySelectorAll('[style*="--dm-fx-foot"]');
    var rows = [];
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      var box = t.getBoundingClientRect();
      if (!box.width || !t.firstElementChild) continue;
      var list = (t.closest && t.closest('.swiper-wrapper, [data-atom-type="list"], dm-list')) || t.parentElement;
      var quote = t.querySelector('[style*="--dm-fx-clamp"]');
      var cs = quote ? getComputedStyle(quote) : null;
      var line = cs ? parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 : 24;
      var row = null;
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].list === list && Math.abs(rows[r].top - box.top) <= 2) { row = rows[r]; break; }
      }
      if (!row) { row = { list: list, top: box.top, tiles: [], min: Infinity, max: 0, line: line }; rows.push(row); }
      var h = t.firstElementChild.getBoundingClientRect().height;
      row.tiles.push(t);
      row.min = Math.min(row.min, h);
      row.max = Math.max(row.max, h);
      row.line = Math.max(row.line, line);
    }
    for (var k = 0; k < rows.length; k++) {
      var v = rows[k].max - rows[k].min <= rows[k].line + 1 ? "pin" : "hug";
      for (var j = 0; j < rows[k].tiles.length; j++) {
        if (rows[k].tiles[j].getAttribute("data-dm-fx-foot") !== v) rows[k].tiles[j].setAttribute("data-dm-fx-foot", v);
      }
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(measure);
  }

  function expand(t) {
    var target = t.previousElementSibling;
    if (!target) return;
    target.setAttribute("data-dm-expanded", "");
    t.setAttribute("data-dm-fx-active", "false");
    // The row may now differ by more than a line (system 4 · tile rows).
    schedule();
  }

  // CAPTURE phase: a review tile in a carousel sits inside Swiper, whose own
  // capture-phase click guard (`preventClicksPropagation`, and
  // `slideToClickedSlide` turning a tap on a partly visible slide into
  // navigation) stopped the click before it bubbled here, so "Read more" on
  // the peeking next tile did nothing (mobile review 2, Daymark landing at
  // 430). The document's capture listener runs before any carousel's.
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[style*="--dm-fx-readmore"]') : null;
    if (!t || document.documentElement.hasAttribute("data-dm-edit")) return;
    e.preventDefault();
    expand(t);
  }, true);
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var t = e.target && e.target.closest ? e.target.closest('[style*="--dm-fx-readmore"]') : null;
    if (!t || document.documentElement.hasAttribute("data-dm-edit")) return;
    e.preventDefault();
    expand(t);
  });

  // Stylesheets and web fonts change line heights after first paint without
  // touching width or text: forget every measure then.
  function remeasure() {
    if (seen) seen = new WeakMap();
    schedule();
  }
  window.addEventListener("resize", schedule);
  window.addEventListener("load", remeasure);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(remeasure);
  function start() {
    schedule();
    if (!document.body) return;
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
