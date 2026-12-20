/**
 * Dropmagic Bundle — `<dm-bundle>` custom element. Selection-only component
 * (emit-only, per the centralized-reception rule): a bar-card click flips the
 * active tier and emits `dm:bundle-selected`. ALL reception — repricing the bar
 * cards from the live variant and recording the chosen tier for add-to-cart —
 * lives in dm-dropmagic.js, like every other atom's reactions.
 *
 * Published DOM (see dm-bundle.liquid + the dm-card.liquid bar stamp):
 *
 *   <dm-bundle data-bundle-id data-bars='{currency,items:[BarItem,…]}' data-dm-product-id>
 *     <dm-card data-bundle-bar data-bar-id data-active> … </dm-card>  ← one per tier
 *     <dm-card data-bundle-bar data-bar-id data-active> … </dm-card>
 *   </dm-bundle>
 *
 * `data-bars` is the resolved `shop_discounts.bar_items` JSON, baked at publish
 * so the runtime prices + builds cart lines with no storefront DB call.
 *
 * Cart contract (the discount Function uses the `bundles`/`extraBars` config,
 * which selects the discount by the line's `_bar_id` = the PICKED tier; so
 * mixed QB+bxgy bundles + same-quantity tiers resolve correctly):
 *   QB   → 1 line  qty=tier.quantity   props {_bundle_type:"quantity-breaks", _bar_id}
 *   bxgy → 1 "get" line (qty=getQty) + 1 "buy" line (qty=buyQty),
 *          props {_bundle_type:"get"|"buy", _bar_id}; GET first (the `bundles`
 *          path discounts the GET line). `_bar_id` drives the discount; the
 *          quantities are the cart contents (a Function can't add products).
 * The line build + POST live in dm-dropmagic.js's `addToCart`; this file only
 * selects and announces.
 *
 * Plain ES2017, IIFE-wrapped, idempotent. Zero `dm.on(...)` — reactions are
 * central in dm-dropmagic.js.
 */
(function () {
  if (window.__dmBundleInit) return;
  window.__dmBundleInit = true;

  // The edit canvas sets `data-dm-edit` on <html>. There, clicks select the
  // atom and React renders the active bar (bundleManualStamp) + prices (text
  // render.tsx) — so this runtime stays a no-op.
  function isEdit() {
    return document.documentElement.hasAttribute("data-dm-edit");
  }

  // Flip data-active across this bundle's bar cards, then announce the choice.
  // dm-dropmagic.js records it (for add-to-cart) and reprices the cards.
  function selectBar(bundleEl, card) {
    var cards = bundleEl.querySelectorAll("[data-bundle-bar]");
    for (var i = 0; i < cards.length; i++) {
      cards[i].setAttribute("data-active", cards[i] === card ? "true" : "false");
    }
    // A page can show its offer more than once (the buy box + a mid-page
    // offer section, several hero formats): all copies are the same tiers of
    // the same product, and the cart takes whichever was picked last, so every
    // copy shows that pick. Only the ACTIVE TIER is mirrored — each copy keeps
    // pricing its own cards and its own per-unit pickers (dm-dropmagic.js
    // scopes both to the copy). A copy that has no card for this tier (a
    // different offer for the same product) keeps its own selection.
    var productId = bundleEl.getAttribute("data-dm-product-id");
    var barId = card.getAttribute("data-bar-id");
    if (productId && barId) {
      var twins = document.querySelectorAll('dm-bundle[data-dm-product-id="' + productId + '"]');
      for (var t = 0; t < twins.length; t++) {
        if (twins[t] === bundleEl) continue;
        var twinCards = twins[t].querySelectorAll("[data-bundle-bar]");
        var hasTier = false;
        for (var k = 0; k < twinCards.length; k++) {
          if (twinCards[k].getAttribute("data-bar-id") === barId) { hasTier = true; break; }
        }
        if (!hasTier) continue;
        for (var j = 0; j < twinCards.length; j++) {
          twinCards[j].setAttribute("data-active", twinCards[j].getAttribute("data-bar-id") === barId ? "true" : "false");
        }
      }
    }
    if (!window.dropmagic) return;
    window.dropmagic.emit("dm:bundle-selected", {
      productId: bundleEl.getAttribute("data-dm-product-id") || null,
      bundleId: bundleEl.getAttribute("data-bundle-id") || null,
      barId: card.getAttribute("data-bar-id") || null,
      // The copy the shopper picked in: its per-unit rows are the cart's.
      bundleEl: bundleEl,
    });
  }

  class DmBundle extends HTMLElement {
    connectedCallback() {
      this.addEventListener("click", this._onClick);
      // The canvas (view mode: /preview, the preview overlay) injects this
      // script BEFORE React mounts the page, so the page-level `runInitial`
      // below finds no bundle there, and React's stamp draws the preselected
      // tier active while nothing ever told dm-dropmagic.js: add to cart then
      // added one unit. Each bundle therefore also selects its initial tier
      // itself, once its cards exist (React may render the shell first, with
      // the offer still loading). The storefront's `runInitial` gets there
      // first and marks the element, so this is a no-op there.
      if (!isEdit() && !this._dmInitialDone) this._watchInitial();
    }
    disconnectedCallback() {
      this.removeEventListener("click", this._onClick);
      if (this._dmInitialObs) {
        this._dmInitialObs.disconnect();
        this._dmInitialObs = null;
      }
    }
    _watchInitial() {
      var host = this;
      if (initialSelect(host)) return;
      if (this._dmInitialObs || typeof MutationObserver === "undefined") return;
      this._dmInitialObs = new MutationObserver(function () {
        if (initialSelect(host) && host._dmInitialObs) {
          host._dmInitialObs.disconnect();
          host._dmInitialObs = null;
        }
      });
      this._dmInitialObs.observe(this, { childList: true, subtree: true });
    }
    _onClick = (e) => {
      if (isEdit()) return;
      var target = e.target;
      if (!target || !target.closest) return;
      var card = target.closest("[data-bundle-bar]");
      // Ignore clicks bubbling from a card in a NESTED bundle (defensive).
      if (!card || card.closest("dm-bundle") !== this) return;
      selectBar(this, card);
    };
  }

  customElements.define("dm-bundle", DmBundle);

  // Initial selection — one pass once the DOM (+ product blobs) is parsed.
  // Page-scoped (not per connectedCallback) so the product JSON blob and every
  // bar card are guaranteed present. Pick the preselected bar
  // (`data-bars[].isPreselected`) or the first card, mark it active, and emit —
  // dm-dropmagic.js then records the tier + prices the bars on first paint.
  //
  // `initialSelect` is that pick for ONE bundle, shared with the element's own
  // connect-time path (canvas). Returns false while the bundle has no card yet.
  // Order: the preselected tier, else a card the render already drew active
  // (the canvas stamp), else the first, so the tier drawn selected on load IS
  // the tier the cart adds.
  function initialSelect(el) {
    if (el._dmInitialDone) return true;
    var cards = el.querySelectorAll("[data-bundle-bar]");
    if (!cards.length) return false;
    el._dmInitialDone = true;

    var drawn = null;
    for (var a = 0; a < cards.length; a++) {
      if (cards[a].getAttribute("data-active") === "true") {
        drawn = cards[a];
        break;
      }
    }

    var preselectedId = null;
    try {
      // Two shapes: `{currency, items}` since bars started carrying the
      // currency they were baked in, a bare array on pages published before
      // that. Selection is currency-blind either way — pricing lives in
      // dm-dropmagic.js — but the array walk must not iterate the envelope.
      var raw = JSON.parse(el.getAttribute("data-bars") || "[]");
      var bars = Array.isArray(raw) ? raw : (raw && raw.items) || [];
      for (var b = 0; b < bars.length; b++) {
        if (bars[b] && bars[b].isPreselected) {
          preselectedId = bars[b].id;
          break;
        }
      }
    } catch (_) {}

    var chosen = null;
    if (preselectedId) {
      for (var c = 0; c < cards.length; c++) {
        if (cards[c].getAttribute("data-bar-id") === preselectedId) {
          chosen = cards[c];
          break;
        }
      }
    }
    selectBar(el, chosen || drawn || cards[0]);
    return true;
  }

  function runInitial() {
    if (isEdit()) return;
    var bundles = document.querySelectorAll("dm-bundle");
    for (var i = 0; i < bundles.length; i++) initialSelect(bundles[i]);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runInitial);
  } else {
    runInitial();
  }
})();
