/**
 * dm-counter.js — `<dm-counter>`, the Counter atom: the number behind a
 * social-proof line ("14 people are viewing this", "38 sold in the last 24
 * hours"). Single source of truth for both surfaces (storefront `<script
 * src>` in dm-head.liquid; editor via `canvas/runtime-scripts.ts`).
 *
 * Fills the `counter.value` binds inside it (whole Texts and highlight spans)
 * with a number built from three attributes:
 *   data-counter-value     the starting number
 *   data-counter-range     each visitor's number sits within ± this of it
 *   data-counter-interval  seconds between ±1 drifts (0 = holds for the visit)
 *
 * In the edit canvas (`data-dm-edit` on <html>) it always shows the starting
 * number exactly, so the merchant sees what they typed. In the preview and on
 * the storefront each visitor gets value + a random whole number in
 * [-range, +range] (never below 1), picked once and kept in sessionStorage, so
 * a reload shows the same figure. With an interval it then drifts by ±1 inside
 * that window every `interval` seconds, unless the visitor prefers reduced
 * motion. Numbers are written with the page language's digit grouping.
 *
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmCounterInit) return;
  window.__dmCounterInit = true;

  var STORAGE_PREFIX = "dm-counter:";

  function editing() {
    return document.documentElement.hasAttribute("data-dm-edit");
  }

  function reducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) {
      return false;
    }
  }

  function wholeNumber(raw, fallback) {
    var n = parseInt(String(raw == null ? "" : raw).replace(/[^\d-]/g, ""), 10);
    return isNaN(n) ? fallback : n;
  }

  // Digit grouping in the page language ("1,204" / "1 204"), when the hub
  // says what that language is; plain digits otherwise.
  function format(n) {
    var dm = window.dropmagic;
    var lang = dm && typeof dm.lang === "function" ? dm.lang() : "";
    if (lang && window.Intl && Intl.NumberFormat) {
      try {
        return new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format(n);
      } catch (e) {
        /* an unknown tag falls through to plain digits */
      }
    }
    return String(n);
  }

  function readStored(key) {
    try {
      var raw = window.sessionStorage.getItem(key);
      return raw == null ? null : parseInt(raw, 10);
    } catch (e) {
      return null;
    }
  }

  function writeStored(key, n) {
    try {
      window.sessionStorage.setItem(key, String(n));
    } catch (e) {
      /* private mode / blocked storage: the number just won't survive a reload */
    }
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  class DmCounter extends HTMLElement {
    connectedCallback() {
      var self = this;
      // The canvas re-renders props as attributes AND re-renders the bound
      // Texts with their authored placeholder: follow both (writes are
      // guarded, so the observer never loops on its own writes).
      this._observer = new MutationObserver(function () {
        self.sync();
      });
      this._observer.observe(this, {
        attributes: true,
        attributeFilter: ["data-counter-value", "data-counter-range", "data-counter-interval"],
        childList: true,
        subtree: true,
        characterData: true,
      });
      // Edit ↔ preview flips `data-dm-edit` on the canvas <html> live.
      this._modeObserver = new MutationObserver(function () {
        self.sync();
      });
      this._modeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-dm-edit"],
      });
      queueMicrotask(function () {
        self.sync();
      });
    }

    disconnectedCallback() {
      if (this._observer) this._observer.disconnect();
      if (this._modeObserver) this._modeObserver.disconnect();
      this._stop();
      this._config = null;
    }

    _stop() {
      if (this._timer) clearInterval(this._timer);
      this._timer = null;
    }

    // Re-picks only when the inputs (or the edit/preview mode) change, so a
    // re-render or a child edit never reshuffles the visitor's number.
    sync() {
      var base = Math.max(0, wholeNumber(this.getAttribute("data-counter-value"), 0));
      var range = Math.max(0, wholeNumber(this.getAttribute("data-counter-range"), 0));
      var seconds = Math.max(0, parseFloat(this.getAttribute("data-counter-interval") || "0") || 0);
      var edit = editing();
      var config = base + "|" + range + "|" + seconds + "|" + (edit ? "edit" : "live");

      if (config !== this._config) {
        this._config = config;
        this._stop();
        if (edit) {
          this._n = base;
        } else {
          var lo = Math.max(1, base - range);
          var hi = Math.max(lo, base + range);
          var key = STORAGE_PREFIX + base + ":" + range;
          var stored = readStored(key);
          if (stored == null || isNaN(stored) || stored < lo || stored > hi) {
            stored = clamp(base + Math.floor(Math.random() * (2 * range + 1)) - range, lo, hi);
            writeStored(key, stored);
          }
          this._n = stored;
          if (seconds > 0 && hi > lo && !reducedMotion()) this._drift(key, lo, hi, seconds);
        }
      }
      this._paint();
    }

    _drift(key, lo, hi, seconds) {
      var self = this;
      this._timer = setInterval(function () {
        var step = Math.random() < 0.5 ? -1 : 1;
        var next = self._n + step;
        // At an edge, step back inside rather than stalling there.
        if (next < lo || next > hi) next = self._n - step;
        self._n = clamp(next, lo, hi);
        writeStored(key, self._n);
        self._paint();
      }, Math.max(1000, seconds * 1000));
    }

    _paint() {
      var text = format(this._n == null ? 0 : this._n);
      var nodes = this.querySelectorAll('[data-bind="counter.value"]');
      for (var i = 0; i < nodes.length; i++) {
        // A nested counter owns its own binds.
        if (nodes[i].closest("dm-counter") !== this) continue;
        setText(nodes[i], text);
      }
    }
  }

  if (!customElements.get("dm-counter")) customElements.define("dm-counter", DmCounter);
})();
