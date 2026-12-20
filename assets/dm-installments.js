/**
 * dm-installments.js — `<dm-installments>`, the pay-in-4 line. One file for
 * both surfaces (storefront `<script src>` in dm-head.liquid; editor via
 * `canvas/runtime-scripts.ts`).
 *
 * The amount follows what the shopper PAYS: the selected bundle / plan tier's
 * total when an offer prices this product (the hub records it,
 * `dm.getSelectedTotal`, and announces `dm:selected-total` on every tier,
 * variant or per-unit pick), else the selected variant's price (D103).
 *
 * Storefront: the element holds a hidden Shopify product form whose
 * `{{ form | payment_terms }}` renders Shop Pay Installments' own banner
 * (nothing at all when the store doesn't offer it). Shopify re-prices the
 * banner from the form's `input[name="id"]`, so on `dm:variant-resolved` we
 * point that input at the selected variant and fire `change`. Shopify's
 * banner only knows one unit of the variant, so when a tier whose total is
 * not that price is picked, the element shows its own line (runtime string
 * `payInInstallments`, tier total / 4) in the banner's place — and only when
 * Shopify DID render a banner, i.e. the store offers Shop Pay Installments.
 *
 * Editor + previews (`data-installments-mock`): a stand-in line; the amount
 * is the same figure / 4 through the hub's money formatter.
 *
 * Per-element listeners (connect / disconnect) — the atom stays one file and
 * only reads the hub. Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmInstallmentsInit) return;
  window.__dmInstallmentsInit = true;

  var COUNT = 4;

  function productIdOf(el) {
    var own = el.getAttribute("data-dm-product-id");
    if (own) return own;
    var blob = document.querySelector('script[type="application/json"][data-dm-product-id]');
    return blob ? blob.getAttribute("data-dm-product-id") : null;
  }

  class DmInstallments extends HTMLElement {
    connectedCallback() {
      var self = this;
      this._onVariant = function (e) {
        var d = (e && e.detail) || {};
        var pid = productIdOf(self);
        if (d.productId != null && pid != null && String(d.productId) !== String(pid)) return;
        if (d.variantId != null) self._variantId = d.variantId;
        self.sync(pid);
      };
      this._onTotal = function (e) {
        var d = (e && e.detail) || {};
        var pid = productIdOf(self);
        if (d.productId != null && pid != null && String(d.productId) !== String(pid)) return;
        self.sync(pid);
      };
      document.addEventListener("dm:variant-resolved", this._onVariant);
      document.addEventListener("dm:selected-total", this._onTotal);
      // A tier already priced before this element connected (nothing to do
      // otherwise: the first paint is Liquid's / React's own figure).
      var pid = productIdOf(this);
      var dm = window.dropmagic;
      if (dm && dm.getSelectedTotal && pid != null && dm.getSelectedTotal(pid) != null) this.sync(pid);
    }

    disconnectedCallback() {
      document.removeEventListener("dm:variant-resolved", this._onVariant);
      document.removeEventListener("dm:selected-total", this._onTotal);
    }

    variant(pid) {
      var dm = window.dropmagic;
      if (!dm || !dm.getVariant || pid == null) return null;
      var id = this._variantId;
      if (id == null && dm.getPurchaseState) {
        var st = dm.getPurchaseState(pid);
        if (st && st.variantId != null) id = st.variantId;
      }
      if (id == null) {
        var input = this.querySelector('form input[name="id"]');
        if (input && input.value) id = input.value;
      }
      return id == null ? null : dm.getVariant(pid, id);
    }

    sync(pid) {
      var dm = window.dropmagic;
      if (!dm || pid == null) return;
      var v = this.variant(pid);
      var tier = dm.getSelectedTotal ? dm.getSelectedTotal(pid) : null;
      var cents = tier != null ? tier : v && typeof v.price === "number" ? v.price : null;
      if (this.hasAttribute("data-installments-mock")) {
        var amount = this.querySelector("[data-installments-amount]");
        var text = cents != null && dm.formatMoney ? dm.formatMoney(Math.round(cents / COUNT)) : "";
        if (amount && text && amount.textContent !== text) amount.textContent = text;
        return;
      }
      if (v) {
        var input = this.querySelector('form input[name="id"]');
        if (input && input.value !== String(v.id)) {
          input.value = String(v.id);
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      this.syncTierLine(dm, v, tier);
    }

    // Storefront only: our line in Shopify's banner's place while the picked
    // tier costs something else than one unit of the variant.
    syncTierLine(dm, v, tier) {
      var banner = this.querySelector("shopify-payment-terms");
      var own = this.querySelector("[data-installments-tier]");
      var show = !!banner && tier != null && !!v && tier !== v.price && !!dm.formatMoney && !!dm.t;
      if (!show) {
        if (own) own.hidden = true;
        if (banner) banner.hidden = false;
        return;
      }
      if (!own) {
        own = document.createElement("span");
        own.className = "dm-installments__line";
        own.setAttribute("data-installments-tier", "");
        this.appendChild(own);
      }
      var words = dm.t("payInInstallments", { n: COUNT, amount: "\u0000" }).split("\u0000");
      own.textContent = "";
      own.appendChild(document.createTextNode(words[0] || ""));
      var amt = document.createElement("span");
      amt.className = "dm-installments__amount";
      amt.textContent = dm.formatMoney(Math.round(tier / COUNT));
      own.appendChild(amt);
      own.appendChild(document.createTextNode((words[1] || "") + " "));
      var brand = document.createElement("span");
      brand.className = "dm-installments__brand";
      brand.textContent = "Shop Pay";
      own.appendChild(brand);
      own.hidden = false;
      banner.hidden = true;
    }
  }

  if (!customElements.get("dm-installments")) customElements.define("dm-installments", DmInstallments);
})();
