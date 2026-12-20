/**
 * dm-gate.js — `<dm-gate>` ("Show when"), the conversion pass's real-condition
 * container. Single source of truth for both surfaces (storefront `<script
 * src>` in dm-head.liquid; editor via `canvas/runtime-scripts.ts`).
 *
 * A gate opens (`data-gate-open="true"`) only while a REAL condition holds:
 *   stock-low   the selected variant is tracked and has 1…threshold left;
 *               fills `[data-bind="stock.count"]` inside it.
 *   stock-in    the selected variant can be bought above the threshold (or
 *               untracked: Shopify always sells it).
 *   stock-out   the selected variant is sold out. A form inside (notify-me)
 *               gets a hidden `contact[tags]` naming the variant.
 *   cart-added  after `dm:cart-added`, for `data-gate-duration` seconds (0 =
 *               stays), unless a cart drawer already shows the add
 *               (`data-gate-drawer="hide"`).
 *
 * Inventory comes from the product blob (`inventory_tracked` /
 * `inventory_quantity`, dm-head.liquid). An unknown count never opens a
 * stock-low gate — no guessing. The editor has no inventory, so there a gate
 * honours `data-gate-preview` (open / closed) and otherwise draws closed
 * gates as ghosts (dm-theme.css § Conversion parts).
 *
 * Manual source (`data-gate-source="manual"`, the merchant's opt-in): a
 * stock-low / stock-in gate is open whatever the inventory says (a sold-out
 * variant still closes it); `stock.count` is `data-gate-count` (the units
 * left they typed), `[data-bind="stock.claimed"]` and the bar are
 * `data-gate-claimed` (percent claimed, 0-100). With `data-gate-drop="on"`
 * the typed count goes down by one every so often during the visit, to no
 * less than about half of it, kept in sessionStorage so a reload doesn't
 * give the units back. Without that attribute nothing here runs.
 *
 * Reception note: listeners are per element (attached on connect, removed on
 * disconnect) rather than in dm-dropmagic.js, so the atom stays one
 * self-contained file; it only READS the hub (`getProduct`,
 * `getPurchaseState`) and never emits.
 *
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmGateInit) return;
  window.__dmGateInit = true;

  // Mirror of CART_UI_SELECTOR in dm-dropmagic.js minus the gate itself.
  var CART_UI = [
    'dm-sheet[data-sheet-open-on="cart"]',
    "cart-drawer",
    "cart-notification",
    "#CartDrawer",
    "[data-cart-drawer]",
  ].join(",");

  function simulated() {
    var html = document.documentElement;
    return html.hasAttribute("data-dm-edit") || html.hasAttribute("data-dm-preview");
  }

  function hub() {
    return window.dropmagic || null;
  }

  function productIdOf(el) {
    var own = el.getAttribute("data-dm-product-id");
    if (own) return own;
    var blob = document.querySelector('script[type="application/json"][data-dm-product-id]');
    return blob ? blob.getAttribute("data-dm-product-id") : null;
  }

  function productOf(pid) {
    var dm = hub();
    if (dm && dm.getProduct) return dm.getProduct(pid);
    var s = document.querySelector('script[type="application/json"][data-dm-product-id="' + pid + '"]');
    try {
      return s ? JSON.parse(s.textContent || "{}") : null;
    } catch (e) {
      return null;
    }
  }

  function variantOf(pid, variantId) {
    var p = pid ? productOf(pid) : null;
    var list = (p && p.variants) || [];
    if (!list.length) return null;
    var id = variantId;
    var dm = hub();
    if (id == null && dm && dm.getPurchaseState) id = dm.getPurchaseState(pid).variantId;
    if (id != null) {
      for (var i = 0; i < list.length; i++) if (list[i].id === Number(id)) return list[i];
    }
    for (var j = 0; j < list.length; j++) if (list[j].available) return list[j];
    return list[0];
  }

  // "out" | "low" | "in" | "available" (buyable, count unknown) | "unknown"
  function stockState(v, threshold) {
    if (!v) return "unknown";
    if (v.available === false) return "out";
    if (v.inventory_tracked === true && typeof v.inventory_quantity === "number") {
      // Tracked at 0 or below but still buyable = "continue selling": a
      // backorder, never a low-stock claim.
      if (v.inventory_quantity <= 0) return "available";
      return v.inventory_quantity <= threshold ? "low" : "in";
    }
    return "available";
  }

  // ── manual source ──
  function manualNumber(el, attr, max) {
    var n = parseInt(el.getAttribute(attr) || "", 10);
    if (!isFinite(n) || n < 0) return null;
    return max != null ? Math.min(max, n) : n;
  }

  // The session's own count for a `drop` gate: { n, floor }. Keyed by the
  // block and the typed number, so retyping it starts over.
  function dropKey(el, typed) {
    var key = el.getAttribute("data-gate-key");
    if (!key) {
      var all = document.querySelectorAll("dm-gate");
      key = window.location.pathname + "#" + Array.prototype.indexOf.call(all, el);
    }
    return "dm-stock:" + key + ":" + typed;
  }
  function readDrop(el, typed) {
    if (!simulated()) {
      try {
        var stored = parseInt(window.sessionStorage.getItem(dropKey(el, typed)), 10);
        if (isFinite(stored) && stored > 0 && stored <= typed) return stored;
      } catch (_) {}
    }
    return typed;
  }
  function writeDrop(el, typed, n) {
    if (simulated()) return;
    try {
      window.sessionStorage.setItem(dropKey(el, typed), String(n));
    } catch (_) {}
  }

  function setAttr(el, name, value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  class DmGate extends HTMLElement {
    connectedCallback() {
      var self = this;
      this._when = this.getAttribute("data-gate-when") || "stock-low";
      if (this._when === "cart-added") {
        setAttr(this, "role", "status");
        setAttr(this, "aria-live", "polite");
      }
      this._onVariant = function (e) {
        var d = (e && e.detail) || {};
        var pid = productIdOf(self);
        if (d.productId != null && pid != null && String(d.productId) !== String(pid)) return;
        self._variantId = d.variantId;
        self.sync();
      };
      this._onAdded = function (e) {
        if (self._when !== "cart-added") return;
        // Only the add of THIS gate's product: with two buy boxes (or a sticky
        // bar for another product), adding B must not confirm A.
        var d = (e && e.detail) || {};
        var pid = productIdOf(self);
        if (d.productId != null && pid != null && String(d.productId) !== String(pid)) return;
        if (self.getAttribute("data-gate-drawer") !== "show" && document.querySelector(CART_UI)) return;
        self._added = true;
        self.sync();
        clearTimeout(self._timer);
        var secs = parseInt(self.getAttribute("data-gate-duration") || "5", 10) || 0;
        if (secs > 0) {
          self._timer = setTimeout(function () {
            self._added = false;
            self.sync();
          }, secs * 1000);
        }
      };
      document.addEventListener("dm:variant-resolved", this._onVariant);
      document.addEventListener("dm:cart-added", this._onAdded);
      // The canvas re-renders props as attributes — follow them.
      this._observer = new MutationObserver(function () {
        self._when = self.getAttribute("data-gate-when") || "stock-low";
        self.sync();
      });
      this._observer.observe(this, {
        attributes: true,
        attributeFilter: [
          "data-gate-when",
          "data-gate-threshold",
          "data-gate-preview",
          "data-gate-source",
          "data-gate-count",
          "data-gate-claimed",
          "data-gate-drop",
        ],
      });
      queueMicrotask(function () {
        self.sync();
      });
    }

    disconnectedCallback() {
      document.removeEventListener("dm:variant-resolved", this._onVariant);
      document.removeEventListener("dm:cart-added", this._onAdded);
      if (this._observer) this._observer.disconnect();
      clearTimeout(this._timer);
      clearTimeout(this._dropTimer);
      this._dropTimer = 0;
    }

    // Manual source, `drop`: the units left this session (the stored count,
    // or this page view's own when storage is blocked or on a builder surface).
    _left(typed) {
      var left = readDrop(this, typed);
      if (this._dropMemory != null && this._dropTyped === typed) left = Math.min(left, this._dropMemory);
      return left;
    }

    // One unit less every 25-70 s, never under about half the typed count
    // (and never under 1). One pending timer at most.
    _scheduleDrop(typed) {
      var self = this;
      if (this._dropTimer) return;
      var floor = Math.max(1, Math.ceil(typed / 2));
      if (this._left(typed) <= floor) return;
      this._dropTimer = setTimeout(function () {
        self._dropTimer = 0;
        if (!self.isConnected) return;
        var now = self._left(typed);
        if (now > floor) {
          self._dropMemory = now - 1;
          self._dropTyped = typed;
          writeDrop(self, typed, now - 1);
        }
        self.sync();
      }, 25000 + Math.floor(Math.random() * 45000));
    }

    sync() {
      var when = this._when;
      var threshold = parseInt(this.getAttribute("data-gate-threshold") || "10", 10) || 10;
      var preview = simulated() ? this.getAttribute("data-gate-preview") || "auto" : "auto";
      var open = false;
      var count = "";
      var manual = null;

      if (when === "cart-added") {
        open = !!this._added;
      } else if (this.getAttribute("data-gate-source") === "manual" && when !== "stock-out") {
        // The merchant's own figures: open whatever the inventory says. Only
        // a variant that cannot be bought closes it ("7 left" beside a
        // sold-out button reads as a bug, not as urgency).
        var mv = variantOf(productIdOf(this), this._variantId);
        open = !(mv && mv.available === false);
        var typed = manualNumber(this, "data-gate-count");
        var claimedPct = manualNumber(this, "data-gate-claimed", 100);
        var left = typed;
        if (typed != null && typed > 0 && this.getAttribute("data-gate-drop") === "on") {
          left = this._left(typed);
          this._scheduleDrop(typed);
          // The claimed share moves with the units that went.
          if (claimedPct != null) claimedPct = Math.min(99, claimedPct + (typed - left));
        } else if (this._dropTimer) {
          clearTimeout(this._dropTimer);
          this._dropTimer = 0;
        }
        if (left != null) count = String(left);
        manual = { claimed: claimedPct, left: left };
      } else {
        var v = variantOf(productIdOf(this), this._variantId);
        var state = stockState(v, threshold);
        if (when === "stock-low") open = state === "low";
        else if (when === "stock-in") open = state === "in" || state === "available";
        else if (when === "stock-out") open = state === "out";
        if (state === "low" || state === "in") count = String(v.inventory_quantity);
        if (when === "stock-out" && v && !simulated()) this._tagForms(v);
      }

      if (preview === "open") {
        open = true;
        // A design preview only, never a storefront value (preview is
        // canvas-only): a plausible count under the threshold.
        if (!count && when === "stock-low") count = String(Math.max(1, Math.round(threshold / 3)));
      } else if (preview === "closed") {
        open = false;
      }

      setAttr(this, "data-gate-open", open ? "true" : "false");
      // A stock bar inside (ProgressBar `source: stock`) reads the units left
      // over the threshold from this var (dm-theme.css); full above it. A
      // sliver at least, so "1 left" still draws a bar.
      if (when !== "cart-added") {
        var n = parseInt(count, 10);
        var ratio = count && !isNaN(n) ? Math.max(0.06, Math.min(1, n / threshold)) : 1;
        // Manual "percent claimed": the bar is the share that is gone.
        if (manual && manual.claimed != null) ratio = Math.max(0.06, Math.min(1, manual.claimed / 100));
        var r = String(Math.round(ratio * 1000) / 1000);
        if (this.style.getPropertyValue("--dm-stock-ratio") !== r) this.style.setProperty("--dm-stock-ratio", r);
      }
      var nodes = this.querySelectorAll('[data-bind="stock.count"]');
      for (var i = 0; i < nodes.length; i++) {
        if (count && nodes[i].textContent !== count) nodes[i].textContent = count;
      }
      if (manual && manual.claimed != null) {
        var claimedText = String(manual.claimed);
        var claimedNodes = this.querySelectorAll('[data-bind="stock.claimed"]');
        for (var c = 0; c < claimedNodes.length; c++) {
          if (claimedNodes[c].textContent !== claimedText) claimedNodes[c].textContent = claimedText;
        }
      }
    }

    // Notify-me: Shopify has no native back-in-stock, so the request rides
    // the customer form as tags (`back-in-stock`, `bis-<variant id>`) the
    // merchant can filter customers by. See the notify-me molecule notes.
    _tagForms(v) {
      var forms = this.querySelectorAll("form[data-form-action]");
      for (var i = 0; i < forms.length; i++) {
        var input = forms[i].querySelector('input[name="contact[tags]"]');
        if (!input) {
          input = document.createElement("input");
          input.type = "hidden";
          input.name = "contact[tags]";
          forms[i].appendChild(input);
        }
        var value = "back-in-stock,bis-" + v.id;
        if (input.value !== value) input.value = value;
      }
    }
  }

  if (!customElements.get("dm-gate")) customElements.define("dm-gate", DmGate);
})();
