/**
 * dm-coupon.js — `<dm-coupon>`, the Coupon atom (buy-box add-ons: the coupon
 * ticket). Single source of truth for both surfaces (storefront `<script
 * src>` in dm-head.liquid; editor via `canvas/runtime-scripts.ts`).
 *
 * Fills the `coupon.*` binds inside it (whole Texts and highlight spans):
 *   coupon.code    the code (`data-coupon-code`)
 *   coupon.value   what it takes off: "10%" (percent) or the money amount
 *   coupon.price   the selected variant's price after the code
 *   coupon.saving  what the code saves on that variant
 * and re-prices on `dm:variant-resolved`. The discount math is display only:
 * Shopify applies the merchant's real discount at checkout, so the value the
 * merchant types must be that discount's.
 *
 * A Button inside with `data-button-action="copy-code"` copies the code to
 * the clipboard and flashes "Copied ✓" for ~1.8s (the add-to-cart button's
 * state mechanism: `data-state` + `data-state-label`, drawn by dm-theme.css
 * over the faded authored label), announced politely. No-op in the editor.
 *
 * An empty code hides the coupon on the storefront (`data-coupon-empty`,
 * dm-theme.css); the editor draws it as a ghost so it stays editable.
 *
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmCouponInit) return;
  window.__dmCouponInit = true;

  var COPIED_MS = 1800;

  function hub() {
    return window.dropmagic || null;
  }

  function editing() {
    return document.documentElement.hasAttribute("data-dm-edit");
  }

  function t(key, fallback) {
    var dm = hub();
    var s = dm && dm.t ? dm.t(key) : "";
    return s || fallback;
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

  // The selected variant (the hub's purchase state), else the first
  // available one — what Liquid's `selected_or_first_available_variant` paints.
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

  function money(cents) {
    var dm = hub();
    if (dm && dm.formatMoney) return dm.formatMoney(cents);
    return "$" + (cents / 100).toFixed(2);
  }

  function amountCents(raw) {
    var n = parseFloat(String(raw || "").replace(",", "."));
    return isNaN(n) || n <= 0 ? 0 : Math.round(n * 100);
  }

  function percentOf(raw) {
    var n = parseFloat(String(raw || "").replace(",", "."));
    if (isNaN(n) || n <= 0) return 0;
    return Math.min(100, n);
  }

  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function writeCopied(btn) {
    var drawn = t("copied", "Copied") + " ✓";
    btn.setAttribute("data-state", "copied");
    btn.setAttribute("data-state-label", drawn);
    if (btn.__dmCouponLabel === undefined) btn.__dmCouponLabel = btn.getAttribute("aria-label");
    btn.setAttribute("aria-label", t("codeCopied", "Discount code copied"));
    clearTimeout(btn.__dmCouponTimer);
    btn.__dmCouponTimer = setTimeout(function () {
      btn.removeAttribute("data-state");
      btn.removeAttribute("data-state-label");
      if (btn.__dmCouponLabel) btn.setAttribute("aria-label", btn.__dmCouponLabel);
      else btn.removeAttribute("aria-label");
    }, COPIED_MS);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () {
        return legacyCopy(text);
      });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:-1000px;opacity:0;";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch (e) {
      /* the code stays visible to copy by hand */
    }
    document.body.removeChild(area);
  }

  class DmCoupon extends HTMLElement {
    connectedCallback() {
      var self = this;
      this._onVariant = function (e) {
        var d = (e && e.detail) || {};
        var pid = productIdOf(self);
        if (d.productId != null && pid != null && String(d.productId) !== String(pid)) return;
        self._variantId = d.variantId;
        self.sync();
      };
      this._onClick = function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-button-action="copy-code"]') : null;
        if (!btn || !self.contains(btn)) return;
        e.preventDefault();
        if (editing()) return;
        var code = (self.getAttribute("data-coupon-code") || "").trim();
        if (!code) return;
        copyText(code).then(function () {
          writeCopied(btn);
          var dm = hub();
          if (dm && dm.announce) dm.announce(t("codeCopied", "Discount code copied"));
        });
      };
      this.addEventListener("click", this._onClick);
      document.addEventListener("dm:variant-resolved", this._onVariant);
      // The canvas re-renders props as attributes AND re-renders the bound
      // Texts with their authored placeholder: follow both (writes are
      // guarded, so the observer never loops on its own writes).
      this._observer = new MutationObserver(function () {
        self.sync();
      });
      this._observer.observe(this, {
        attributes: true,
        attributeFilter: ["data-coupon-code", "data-coupon-type", "data-coupon-value"],
        childList: true,
        subtree: true,
        characterData: true,
      });
      queueMicrotask(function () {
        self.sync();
      });
    }

    disconnectedCallback() {
      this.removeEventListener("click", this._onClick);
      document.removeEventListener("dm:variant-resolved", this._onVariant);
      if (this._observer) this._observer.disconnect();
    }

    sync() {
      var code = (this.getAttribute("data-coupon-code") || "").trim();
      var type = this.getAttribute("data-coupon-type") || "percent";
      var raw = this.getAttribute("data-coupon-value") || "";
      if (code) this.removeAttribute("data-coupon-empty");
      else this.setAttribute("data-coupon-empty", "");

      var v = variantOf(productIdOf(this), this._variantId);
      var price = v && typeof v.price === "number" ? v.price : null;
      var value = "";
      var after = "";
      var saving = "";
      if (type === "amount") {
        var off = amountCents(raw);
        if (off) value = money(off);
        if (price != null && off) {
          var cut = Math.min(price, off);
          after = money(price - cut);
          saving = money(cut);
        }
      } else {
        var pct = percentOf(raw);
        if (pct) value = (Math.round(pct * 100) / 100) + "%";
        if (price != null && pct) {
          var saved = Math.round((price * pct) / 100);
          after = money(price - saved);
          saving = money(saved);
        }
      }

      var nodes = this.querySelectorAll('[data-bind^="coupon."]');
      for (var i = 0; i < nodes.length; i++) {
        var bind = nodes[i].getAttribute("data-bind");
        // A nested coupon owns its own binds.
        if (nodes[i].closest("dm-coupon") !== this) continue;
        if (bind === "coupon.code") setText(nodes[i], code);
        else if (bind === "coupon.value") setText(nodes[i], value);
        else if (bind === "coupon.price") setText(nodes[i], after);
        else if (bind === "coupon.saving") setText(nodes[i], saving);
      }
    }
  }

  if (!customElements.get("dm-coupon")) customElements.define("dm-coupon", DmCoupon);
})();
