/**
 * dm-value-bar.js — `<dm-value-bar>`, the bar drawn TO SCALE (design-system
 * v2, comparison & pricing). Single source of truth for both surfaces
 * (storefront `<script src>` in dm-head.liquid; editor via
 * `canvas/runtime-scripts.ts`), so the canvas and the store draw the same
 * lengths.
 *
 * A bar measures the FIGURE it carries: the first number in its cap
 * (`[data-bar-cap]`, the copy at the end of the fill), else its
 * `data-bar-value`. Every bar of one section on one axis
 * (`data-bar-axis` × `data-bar-orientation`) shares:
 *   --dm-bar-ratio    figure ÷ the axis' largest figure (0…1)
 *   --dm-bar-reserve  the widest (horizontal) / tallest (vertical) cap + gap,
 *                     so every bar has the same length to grow into
 *   --dm-bar-seg      the part (`data-bar-segment`) ÷ the figure (0…1)
 * dm-theme.css turns those into lengths. A bar whose figure can't be read
 * stays empty (`data-bar-empty`): no invented length ever paints.
 *
 * Live figures: a cap bound to `product.price` is rewritten by
 * dm-dropmagic.js on a variant change; the per-bar MutationObserver sees the
 * new text and the axis re-scales. Cap size changes (fonts loading, a phone
 * re-wrap) re-measure through a ResizeObserver.
 *
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmValueBarInit) return;
  window.__dmValueBarInit = true;

  /** First number in a figure string, money-aware: "$1,299.00", "1.299,00 €",
   *  "1 299", "$2,400*", "12-14g" (→ 12). Null when there is none. A last
   *  separator followed by 1–2 digits is the decimal mark; one followed by
   *  three digits groups thousands. */
  function parseFigure(text) {
    if (!text) return null;
    var m = String(text).replace(/ | /g, " ").match(/\d(?:[\d.,' ]*\d)?/);
    if (!m) return null;
    var s = m[0].replace(/[ ']/g, "");
    var last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
    if (last >= 0) {
      var tail = s.length - last - 1;
      if (tail >= 1 && tail <= 2) {
        s = s.slice(0, last).replace(/[.,]/g, "") + "." + s.slice(last + 1);
      } else {
        s = s.replace(/[.,]/g, "");
      }
    }
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  function capOf(bar) {
    for (var i = 0; i < bar.children.length; i++) {
      if (bar.children[i].hasAttribute("data-bar-cap")) return bar.children[i];
    }
    return null;
  }

  function figureOf(bar) {
    var cap = capOf(bar);
    var v = cap ? parseFigure(cap.textContent) : null;
    if (v == null) v = parseFigure(bar.getAttribute("data-bar-value") || "");
    return v;
  }

  function scopeOf(bar) {
    return (
      bar.closest('[data-atom-type="section"], [data-atom-type="preview-tile"]') ||
      bar.ownerDocument
    );
  }

  var pending = [];
  var frame = 0;
  function schedule(scope) {
    if (!scope) return;
    if (pending.indexOf(scope) < 0) pending.push(scope);
    if (frame) return;
    var win = (scope.ownerDocument || scope).defaultView || window;
    frame = win.requestAnimationFrame(function () {
      frame = 0;
      var list = pending;
      pending = [];
      for (var i = 0; i < list.length; i++) layout(list[i]);
    });
  }

  function layout(scope) {
    var bars = scope.querySelectorAll("dm-value-bar");
    var groups = {};
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i];
      var key = (b.getAttribute("data-bar-axis") || "a") + "|" + (b.getAttribute("data-bar-orientation") || "horizontal");
      (groups[key] = groups[key] || []).push(b);
    }
    Object.keys(groups).forEach(function (key) {
      var group = groups[key];
      var vertical = key.split("|")[1] === "vertical";
      var max = 0;
      var reserve = 0;
      var figures = group.map(function (bar) {
        var v = figureOf(bar);
        if (v != null && v > max) max = v;
        var cap = capOf(bar);
        var size = cap && cap.childElementCount ? (vertical ? cap.offsetHeight : cap.offsetWidth) : 0;
        if (size > 0) {
          var cs = bar.ownerDocument.defaultView.getComputedStyle(bar);
          var gap = parseFloat(vertical ? cs.rowGap : cs.columnGap) || 0;
          if (size + gap > reserve) reserve = size + gap;
        }
        return v;
      });
      group.forEach(function (bar, k) {
        var v = figures[k];
        var ratio = max > 0 && v != null && v > 0 ? v / max : 0;
        var seg = parseFigure(bar.getAttribute("data-bar-segment") || "");
        var segRatio = v != null && v > 0 && seg != null && seg > 0 ? Math.min(1, seg / v) : 0;
        bar.style.setProperty("--dm-bar-ratio", String(Math.round(ratio * 10000) / 10000));
        bar.style.setProperty("--dm-bar-reserve", Math.ceil(reserve) + "px");
        bar.style.setProperty("--dm-bar-seg", String(Math.round(segRatio * 10000) / 10000));
        if (v == null || v <= 0) bar.setAttribute("data-bar-empty", "");
        else bar.removeAttribute("data-bar-empty");
        // Lengths animate only once the first, honest layout is on screen.
        if (!bar.hasAttribute("data-bar-ready")) {
          var win = bar.ownerDocument.defaultView || window;
          win.requestAnimationFrame(function () { bar.setAttribute("data-bar-ready", ""); });
        }
      });
    });
  }

  class DmValueBar extends HTMLElement {
    static get observedAttributes() {
      return ["data-bar-value", "data-bar-segment", "data-bar-axis", "data-bar-orientation", "data-bar-size"];
    }

    connectedCallback() {
      var self = this;
      this._scope = scopeOf(this);
      var win = this.ownerDocument.defaultView || window;
      var rescale = function () { schedule(self._scope); };
      if (win.MutationObserver && !this._mo) {
        // The cap's copy (typed, or a live bound price) and the cap itself
        // being re-rendered both re-scale the axis.
        this._mo = new win.MutationObserver(rescale);
        this._mo.observe(this, { childList: true, subtree: true, characterData: true });
      }
      if (win.ResizeObserver && !this._ro) {
        this._ro = new win.ResizeObserver(rescale);
        var cap = capOf(this);
        if (cap) this._ro.observe(cap);
      }
      schedule(this._scope);
    }

    disconnectedCallback() {
      if (this._mo) { this._mo.disconnect(); this._mo = null; }
      if (this._ro) { this._ro.disconnect(); this._ro = null; }
      // The peers left behind re-scale without this bar.
      schedule(this._scope);
    }

    attributeChangedCallback() {
      if (this.isConnected) schedule(scopeOf(this));
    }
  }

  if (!customElements.get("dm-value-bar")) customElements.define("dm-value-bar", DmValueBar);
})();
