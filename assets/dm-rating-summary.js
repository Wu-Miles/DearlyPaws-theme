/**
 * dm-rating-summary.js — `<dm-rating-summary>`, the page's real rating
 * (inline stars + count, or the snapshot card with the 5→1 breakdown). One
 * file for both surfaces (storefront `<script src>` in dm-head.liquid; editor
 * via `canvas/runtime-scripts.ts`).
 *
 * Source (`data-rating-source`):
 *  - default: every `<dm-review-item>` on the page — the Reviews widget's
 *    reviews (`data-review-rating`). Same math as `summarizeReviews`
 *    (src/utils/builder/reviews.ts) and dm-reviews.js: integer stars 1–5,
 *    average to one decimal, stars clipped to the half-rounded average.
 *  - "app": the merchant's own review-app numbers (`data-rating-app-average`
 *    + `data-rating-app-count`, parsed like `parseAppRating`); no breakdown.
 * ONE rating per page (D157, 2026-11-23): a default-source summary reads the
 * page's HEADLINE whenever the page has one (the first app-source summary
 * with valid numbers — the hero's "4.8 · 14,620 reviews" — else a Reviews
 * widget's app numbers), so a section's rating line never counts the 70
 * listed reviews beside a headline of 14,620. No headline → the reviews on
 * the page; none either → the numbers typed on the node. A line in the cart
 * drawer (store chrome, published with no numbers) last takes the numbers the
 * page's own rating line shows.
 * No reviews / no valid numbers → `data-rating-count="0"` (CSS shows the
 * empty text or nothing).
 *
 * One shared MutationObserver (rAF-throttled) re-runs every summary when a
 * review is added, removed or re-rated. Plain ES2017, IIFE, idempotent.
 */
(function () {
  if (window.__dmRatingSummaryInit) return;
  window.__dmRatingSummaryInit = true;

  var STARS = [5, 4, 3, 2, 1];
  var live = [];
  var queued = false;
  var observer = null;

  function stars(value) {
    var n = Math.round(Number(value));
    if (!isFinite(n)) return 5;
    return Math.min(5, Math.max(1, n));
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  // Words from the runtime strings table (dm-dropmagic.js `dm.t`, page
  // language); English if the hub isn't loaded.
  function t(key, vars, fallback) {
    var dm = window.dropmagic;
    return dm && dm.t ? dm.t(key, vars) : fallback;
  }

  function summary() {
    var items = document.querySelectorAll("dm-review-item");
    var ratings = [];
    for (var i = 0; i < items.length; i++) ratings.push(stars(items[i].getAttribute("data-review-rating")));
    var dist = STARS.map(function (s) {
      return ratings.filter(function (r) { return r === s; }).length;
    });
    var total = ratings.reduce(function (a, b) { return a + b; }, 0);
    var count = ratings.length;
    var avg = count ? Math.round((total / count) * 10) / 10 : 0;
    return { count: count, avg: avg, dist: dist };
  }

  // "My review app's numbers" — twin of `parseAppRating` (reviews.ts). Invalid
  // or missing numbers read as no rating, never as a default.
  function appSummary(el) {
    var a = Number(String(el.getAttribute("data-rating-app-average") || "").trim().replace(",", "."));
    var raw = String(el.getAttribute("data-rating-app-count") || "").trim().replace(/[\s,.'\u2019_]/g, "");
    var c = raw === "" ? NaN : Number(raw);
    if (!isFinite(a) || a <= 0 || a > 5 || !isFinite(c) || c < 1 || Math.floor(c) !== c) {
      return { count: 0, avg: 0, dist: [0, 0, 0, 0, 0] };
    }
    return { count: c, avg: Math.round(a * 10) / 10, dist: [0, 0, 0, 0, 0] };
  }

  // A count in the page language's grouping ("6,200", "6 200", "6.200").
  function formatCount(n) {
    try {
      return n.toLocaleString(document.documentElement.lang || "en");
    } catch (e) {
      return String(n);
    }
  }

  function render(el, s) {
    var count = String(s.count);
    if (el.getAttribute("data-rating-count") !== count) el.setAttribute("data-rating-count", count);
    setText(el.querySelector("[data-rating-average]"), s.count ? s.avg.toFixed(1) : "");
    var starsEl = el.querySelector("[data-rating-stars]");
    if (starsEl) starsEl.style.setProperty("--dm-reviews-avg", String(Math.round(s.avg * 2) / 2));
    var noun = s.count === 1 ? t("reviewOne", null, "review") : t("reviewMany", null, "reviews");
    var snapshot = el.getAttribute("data-rating-layout") === "snapshot";
    var vars = { n: formatCount(s.count), reviews: noun, avg: s.count ? s.avg.toFixed(1) : "" };
    setText(
      el.querySelector("[data-rating-count-label]"),
      s.count
        ? snapshot
          ? t("basedOn", vars, "Based on " + vars.n + " " + noun)
          : t("reviewCount", vars, vars.n + " " + noun)
        : ""
    );
    var rows = el.querySelectorAll("[data-rating-dist]");
    for (var i = 0; i < rows.length; i++) {
      var star = parseInt(rows[i].getAttribute("data-rating-dist"), 10);
      var n = s.dist[STARS.indexOf(star)] || 0;
      rows[i].style.setProperty("--dm-reviews-share", s.count ? String(Math.round((n / s.count) * 1000) / 1000) : "0");
      setText(rows[i].querySelector("[data-rating-dist-count]"), String(n));
    }
    var label = s.count ? t("ratingAria", vars, s.avg.toFixed(1) + " out of 5, " + vars.n + " " + noun) : "";
    var source = el.querySelector(".dm-rating-summary__source");
    if (label && source && source.textContent) label += " " + source.textContent;
    // A named platform (its brand mark is decorative): say where the numbers are from.
    var platform = el.getAttribute("data-rating-platform-label");
    if (label && platform) label += ", " + platform;
    if (label) el.setAttribute("aria-label", label);
    else el.removeAttribute("aria-label");
  }

  // The page's own store rating: the first app-source summary with valid
  // numbers (the hero's "4.8 · 1,286 reviews"). Twin of `pageAppRating`
  // (transpile/shopify.ts).
  function pageAppSummary() {
    for (var i = 0; i < live.length; i++) {
      if (live[i].getAttribute("data-rating-source") !== "app") continue;
      var a = appSummary(live[i]);
      if (a.count) return a;
    }
    // Else the review widget's own headline numbers (`source: app` on dm-reviews).
    var widgets = document.querySelectorAll('dm-reviews[data-reviews-source="app"]');
    for (var j = 0; j < widgets.length; j++) {
      var widget = widgets[j];
      var w = appSummary({
        getAttribute: function (name) {
          return widget.getAttribute(name.replace("data-rating-app-", "data-reviews-app-"));
        },
      });
      if (w.count) return w;
    }
    return null;
  }

  // The numbers the page SHOWS when it has no headline and no reviews: the
  // first rating line outside the cart drawer carrying numbers typed on it (a
  // hero line on its `appAverage` / `appCount` fallback).
  function pageTypedSummary() {
    for (var i = 0; i < live.length; i++) {
      if (inCartDrawer(live[i])) continue;
      var a = appSummary(live[i]);
      if (a.count) return a;
    }
    return null;
  }

  function inCartDrawer(el) {
    return !!(el.closest && el.closest('dm-sheet[data-sheet-open-on="cart"]'));
  }

  function runAll() {
    queued = false;
    if (!live.length) return;
    var s = summary();
    // One rating per page (D157): the page's headline when it has one, else
    // the reviews on the page, else the numbers typed on this node.
    var headline = pageAppSummary();
    var typed = null;
    for (var i = 0; i < live.length; i++) {
      var el = live[i];
      var shown = el.getAttribute("data-rating-source") === "app" ? appSummary(el) : headline || (s.count ? s : appSummary(el));
      // The cart drawer's line is store chrome: it lives on every page and is
      // published without one, so it has no numbers of its own. It shows the
      // rating the page it opens over shows, never one of its own making, and
      // nothing on a page with none (`whenEmpty: hide`).
      if (!shown.count && inCartDrawer(el)) {
        if (typed === null) typed = pageTypedSummary() || false;
        if (typed) shown = typed;
      }
      render(el, shown);
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(runAll);
  }

  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "attributes") return schedule();
        var nodes = [].concat([].slice.call(r.addedNodes), [].slice.call(r.removedNodes));
        for (var j = 0; j < nodes.length; j++) {
          var n = nodes[j];
          if (n.nodeType === 1 && (n.tagName === "DM-REVIEW-ITEM" || (n.querySelector && n.querySelector("dm-review-item")))) {
            return schedule();
          }
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-review-rating", "data-rating-source", "data-rating-app-average", "data-rating-app-count", "data-reviews-source", "data-reviews-app-average", "data-reviews-app-count"] });
  }

  class DmRatingSummary extends HTMLElement {
    connectedCallback() {
      live.push(this);
      watch();
      if (!this._wired) {
        this._wired = true;
        this.addEventListener("click", function () {
          if (this.getAttribute("data-rating-link") === "false") return;
          if (document.documentElement.hasAttribute("data-dm-edit")) return;
          var target = document.querySelector("dm-reviews");
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
      schedule();
    }

    disconnectedCallback() {
      var i = live.indexOf(this);
      if (i >= 0) live.splice(i, 1);
    }
  }

  if (!customElements.get("dm-rating-summary")) customElements.define("dm-rating-summary", DmRatingSummary);
})();
