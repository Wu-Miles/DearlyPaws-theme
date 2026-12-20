/**
 * Dropmagic Quantity — `<dm-quantity>` provider custom element. Single source
 * for both surfaces (storefront `<script src>` + editor `?raw` import — see
 * `src/components/builder/AGENTS.md` "Atom interactivity").
 *
 * The stepper is composed of child atoms: two Buttons with
 * `action="quantity-decrease"` / `"quantity-increase"` (→ Icon) flanking a
 * Text bound `quantity`. This element OWNS the behavior: it delegates the
 * button clicks, clamps to `[min, max]` (step), rewrites the `quantity`-bound
 * Text, and emits `dm.setQuantity(productId, qty)` — consumed by
 * dm-dropmagic.js's per-product purchase state + ATC. Emit-only otherwise.
 *
 * (ATC's own delegation keys on `data-button-action="add-to-cart"`, so the
 * quantity buttons never trigger it.)
 *
 * Accessibility (derived here, both surfaces): the ± buttons are icon-only,
 * so they get a localized `aria-label` (unless authored) and
 * `aria-disabled="true"` at the min / max bound; the `quantity`-bound value is
 * a `role=spinbutton` (focusable, `aria-valuenow/-min/-max`, Up/Down/Home/End
 * step it). Re-derived whenever the value text changes, whoever writes it.
 */
(function () {
  if (window.__dmQuantityInit) return;
  window.__dmQuantityInit = true;

  function clampQty(n, min, max) {
    if (isFinite(min) && n < min) n = min;
    if (isFinite(max) && max > 0 && n > max) n = max;
    return n;
  }

  var STEP_BUTTONS =
    '[data-button-action="quantity-increase"], [data-button-action="quantity-decrease"]';
  var CART_BUTTONS =
    '[data-button-action="cart-increase"], [data-button-action="cart-decrease"], [data-button-action="cart-remove"]';
  var LABEL_KEYS = {
    "quantity-increase": "increase",
    "quantity-decrease": "decrease",
    "cart-increase": "increase",
    "cart-decrease": "decrease",
    "cart-remove": "remove",
  };

  function setAttr(el, k, v) {
    if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }
  function t(key) {
    return window.dropmagic && window.dropmagic.t ? window.dropmagic.t(key) : "";
  }

  class DmQuantity extends HTMLElement {
    connectedCallback() {
      this.addEventListener("click", this._onClick);
      this.addEventListener("keydown", this._onKey);
      if (!this._dmObserver) {
        var el = this;
        var queued = false;
        // Value text rewritten (this file, dm-cart.js, React) or buttons
        // re-mounted → re-derive the ARIA.
        this._dmObserver = new MutationObserver(function () {
          if (queued) return;
          queued = true;
          queueMicrotask(function () {
            queued = false;
            el._sync();
          });
        });
        this._dmObserver.observe(this, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["data-quantity-min", "data-quantity-max"],
        });
      }
      this._sync();
    }
    disconnectedCallback() {
      this.removeEventListener("click", this._onClick);
      this.removeEventListener("keydown", this._onKey);
      if (this._dmObserver) {
        this._dmObserver.disconnect();
        this._dmObserver = null;
      }
    }
    _bounds() {
      var min = parseInt(this.getAttribute("data-quantity-min"), 10);
      var max = parseInt(this.getAttribute("data-quantity-max"), 10);
      var step = parseInt(this.getAttribute("data-quantity-step"), 10);
      if (!isFinite(min)) min = 1;
      if (!isFinite(max) || max <= 0) max = NaN;
      if (!isFinite(step) || step < 1) step = 1;
      return { min: min, max: max, step: step };
    }
    _sync() {
      var b = this._bounds();
      var valueEl = this.querySelector('[data-bind="quantity"]');
      var current = valueEl ? parseInt(valueEl.textContent, 10) : NaN;
      var cart = isCartMode(this);
      if (valueEl) {
        setAttr(valueEl, "role", "spinbutton");
        setAttr(valueEl, "tabindex", "0");
        setAttr(valueEl, "aria-label", t("quantity"));
        if (isFinite(current)) setAttr(valueEl, "aria-valuenow", String(current));
        if (!cart) {
          setAttr(valueEl, "aria-valuemin", String(b.min));
          if (isFinite(b.max)) setAttr(valueEl, "aria-valuemax", String(b.max));
          else valueEl.removeAttribute("aria-valuemax");
        }
      }
      var host = this;
      var buttons = this.querySelectorAll(STEP_BUTTONS + ", " + CART_BUTTONS);
      for (var i = 0; i < buttons.length; i++) {
        var btn = buttons[i];
        if (btn.closest("dm-quantity") !== host) continue;
        var action = btn.getAttribute("data-button-action");
        // Authored names win; the runtime only fills the icon-only gap.
        if (!btn.hasAttribute("data-dm-auto-label") && btn.hasAttribute("aria-label")) {
          // authored — leave it
        } else if (LABEL_KEYS[action]) {
          btn.setAttribute("data-dm-auto-label", "");
          setAttr(btn, "aria-label", t(LABEL_KEYS[action]));
        }
        if (cart || !isFinite(current)) continue;
        var atLimit =
          action === "quantity-decrease"
            ? current - b.step < b.min
            : isFinite(b.max) && current + b.step > b.max;
        if (atLimit) setAttr(btn, "aria-disabled", "true");
        else if (btn.hasAttribute("aria-disabled")) btn.removeAttribute("aria-disabled");
      }
    }
    // Spinbutton keys → the same path as the buttons.
    _onKey = (e) => {
      if (window.dropmagic && window.dropmagic.isEditing && window.dropmagic.isEditing()) return;
      var target = e.target;
      if (!target || target.getAttribute("data-bind") !== "quantity") return;
      if (target.closest("dm-quantity") !== this) return;
      var b = this._bounds();
      var current = parseInt(target.textContent, 10);
      if (!isFinite(current)) current = b.min;
      var next = current;
      if (e.key === "ArrowUp" || e.key === "PageUp") next = current + b.step;
      else if (e.key === "ArrowDown" || e.key === "PageDown") next = current - b.step;
      else if (e.key === "Home") next = b.min;
      else if (e.key === "End" && isFinite(b.max)) next = b.max;
      else return;
      e.preventDefault();
      if (isCartMode(this)) {
        // Cart lines step through dm-cart.js — press its button.
        var sel = next > current ? '[data-button-action="cart-increase"]' : '[data-button-action="cart-decrease"]';
        var cb = this.querySelector(sel);
        if (cb && next !== current) cb.click();
        return;
      }
      this._setValue(clampQty(next, b.min, b.max));
    };
    _setValue(next) {
      var valueEl = this.querySelector('[data-bind="quantity"]');
      if (!valueEl) return;
      var current = parseInt(valueEl.textContent, 10);
      if (next === current) return;
      valueEl.textContent = String(next);
      var productId = this.getAttribute("data-dm-product-id");
      if (productId && window.dropmagic) {
        window.dropmagic.setQuantity(productId, next);
      }
    }
    _onClick = (e) => {
      var target = e.target;
      if (!target || !target.closest) return;
      var btn = target.closest(STEP_BUTTONS);
      if (!btn || btn.closest("dm-quantity") !== this) return;
      e.preventDefault();
      if (btn.getAttribute("aria-disabled") === "true") return;
      var inc = btn.getAttribute("data-button-action") === "quantity-increase";

      var valueEl = this.querySelector('[data-bind="quantity"]');
      if (!valueEl) return;

      var b = this._bounds();
      var current = parseInt(valueEl.textContent, 10);
      if (!isFinite(current)) current = b.min;
      this._setValue(clampQty(current + (inc ? b.step : -b.step), b.min, b.max));
    };
  }

  customElements.define("dm-quantity", DmQuantity);

  // A stepper in CART mode drives one cart LINE, not the product's purchase
  // quantity — the `quantity-stepper` molecule's `action` param swaps its
  // buttons to `cart-*` and dm-cart.js takes over the clicks. Its number is
  // that line's quantity (`line.quantity`), so feeding it to setQuantity would
  // make the product's ATC add "whatever is already in the cart".
  //
  // Keyed on the buttons rather than on a drawer/cart-line ancestor because the
  // button action IS the mode switch: a Default-mode stepper placed inside a
  // drawer (an upsell) legitimately drives product quantity, and a cart-mode
  // one outside a line still must not.
  function isCartMode(el) {
    return !!el.querySelector(
      '[data-button-action="cart-increase"], [data-button-action="cart-decrease"]',
    );
  }

  // Initial emit — each stepper's starting value (its `quantity` Text content)
  // into the purchase state, so an untouched stepper still sends the intended
  // quantity (the ATC fallback is 1, but be explicit).
  function runInitial() {
    var steppers = document.querySelectorAll("dm-quantity[data-dm-product-id]");
    for (var i = 0; i < steppers.length; i++) {
      var el = steppers[i];
      if (isCartMode(el)) continue;
      var productId = el.getAttribute("data-dm-product-id");
      var valueEl = el.querySelector('[data-bind="quantity"]');
      if (!productId || !valueEl || !window.dropmagic) continue;
      var v = parseInt(valueEl.textContent, 10);
      if (isFinite(v)) window.dropmagic.setQuantity(productId, v);
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runInitial);
  } else {
    runInitial();
  }
})();
