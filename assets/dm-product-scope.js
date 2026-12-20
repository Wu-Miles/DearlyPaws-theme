/**
 * dm-product-scope.js — fills RECOMMENDED product scopes on the storefront.
 *
 * `<dm-product-scope data-scope-source="recommended">` is server-rendered
 * hidden: Liquid's `recommendations` object only exists when Shopify renders a
 * section through the product-recommendations endpoint. So each scope asks for
 * its own section rendered that way —
 *
 *   {root}recommendations/products?product_id=<page product>&limit=10
 *     &intent=<related|complementary>&section_id=<this section>
 *
 * — one request per (section, anchor, intent), shared by every scope in it,
 * and copies the matching scope's filled markup (`data-scope-key` = its block
 * id, identical on both renders) INTO the live element. Copy-in, not
 * replaceWith: dm-list.js keeps references to its original children to undo a
 * carousel, and a swapped node would resurrect the stale empty one.
 *
 * A slot Shopify leaves empty stays `hidden` (its carousel slide drops out
 * via dm-theme.css). What else hides is scoped to the scope's own ROW — the
 * nearest Collection/List holding it — never the section by default: a card
 * dropped into an ordinary section must not take the section with it (the
 * old "hide the section when nothing filled" blanked a 52-atom page). See
 * `collapseRow`:
 *   - the List hides once EVERY item in it is a recommended scope that
 *     settled empty (any static card, or any picked scope, keeps it);
 *   - then its header and wrappers fold upward while a level holds nothing
 *     but hidden nodes and header-ish text (title, eyebrow, a "Shop all"
 *     link) — so "You may also like" doesn't float over no products;
 *   - the Shopify section host hides only when that fold reaches the
 *     section itself, i.e. the section was nothing but the cross-sell row.
 * A scope outside any List hides only itself. Picked scopes are never
 * touched here (Liquid already hides a gone pick server-side).
 *
 * Storefront-only: the canvas resolves scopes in React from the store's
 * catalog (product-scope/render.tsx) and never loads this file; it also stands
 * down under `data-dm-edit` / `data-dm-preview` like every Shopify call.
 * The picked-product source (`data-scope-source="product"`) is fully
 * server-rendered and needs nothing here.
 */
(function () {
  if (window.__dmProductScopeInit) return;
  window.__dmProductScopeInit = true;

  function simulated() {
    var html = document.documentElement;
    return html.hasAttribute("data-dm-edit") || html.hasAttribute("data-dm-preview");
  }

  var requests = Object.create(null);

  function sectionOf(el) {
    var host = el.closest('[id^="shopify-section-"]');
    return host ? { host: host, id: host.id.replace(/^shopify-section-/, "") } : null;
  }

  function fetchSection(url) {
    if (!requests[url]) {
      requests[url] = fetch(url, { credentials: "same-origin" })
        .then(function (res) {
          if (!res.ok) throw new Error("recommendations " + res.status);
          return res.text();
        })
        .then(function (html) {
          return new DOMParser().parseFromString(html, "text/html");
        })
        .catch(function () {
          return null;
        });
    }
    return requests[url];
  }

  function refreshCarousel(el) {
    var list = el.closest('[data-atom-type="list"]');
    var sw = list && list.__dmSwiper;
    if (sw && typeof sw.update === "function") sw.update();
  }

  // Hide without trusting `[hidden]`: author CSS (`[data-atom-type=group]
  // { display: flex }`, `.shopify-section`) out-ranks the UA's
  // `[hidden] { display: none }`, so the attribute alone shows nothing.
  function collapse(el) {
    el.setAttribute("data-scope-collapsed", "");
    el.style.setProperty("display", "none", "important");
  }

  function isHidden(el) {
    if (el.hidden || el.hasAttribute("data-scope-collapsed")) return true;
    return window.getComputedStyle(el).display === "none";
  }

  // A recommended scope that has resolved and stayed empty.
  function settledEmpty(el) {
    return (
      el.tagName === "DM-PRODUCT-SCOPE" &&
      el.getAttribute("data-scope-source") === "recommended" &&
      el.hasAttribute("data-scope-resolved") &&
      el.hidden
    );
  }

  // The List's own chrome — arrows (outline icon Buttons, so they carry
  // data-atom-type), dots, thumbnails. Never an item.
  var LIST_CHROME =
    ".dm-arrow-group, .swiper-button-prev, .swiper-button-next, .swiper-pagination, .swiper-scrollbar, .dm-thumbs";

  // The List's own items: atoms whose nearest atom ancestor is the List —
  // direct children in group layout, the child of each `.swiper-slide` in
  // carousel layout (the slide wrapper carries no data-atom-type) — minus
  // the List's chrome.
  function listItems(list) {
    var out = [];
    var atoms = list.querySelectorAll("[data-atom-type]");
    for (var i = 0; i < atoms.length; i++) {
      var up = atoms[i].parentElement;
      if (!up || up.closest("[data-atom-type]") !== list) continue;
      var chrome = up.closest(LIST_CHROME);
      if (chrome && list.contains(chrome)) continue;
      out.push(atoms[i]);
    }
    return out;
  }

  // Empty = every item is a recommended scope that settled empty. One
  // pending scope, one static card, or one picked scope keeps the row.
  function rowEmpty(list) {
    var items = listItems(list);
    if (!items.length) return false;
    for (var i = 0; i < items.length; i++) {
      if (!settledEmpty(items[i])) return false;
    }
    return true;
  }

  // Header-ish: a row's title block — text, badges, icons, dividers, links,
  // buttons, in groups. Media, forms, lists or another scope make it content.
  var HEADER_ATOMS = { group: 1, text: 1, badge: 1, icon: 1, divider: 1, link: 1, button: 1 };
  function headerish(el) {
    // Non-content: scripts, and a section's top/bottom shape masks.
    if (el.matches("script, style, template, .dm-mask")) return true;
    var type = el.getAttribute("data-atom-type");
    if (!type || !HEADER_ATOMS[type]) return false;
    var inner = el.querySelectorAll("[data-atom-type]");
    for (var i = 0; i < inner.length; i++) {
      if (!HEADER_ATOMS[inner[i].getAttribute("data-atom-type")]) return false;
    }
    return !el.querySelector("img, video, picture, iframe, form, input, select, textarea");
  }

  // Every element child is hidden, or header-ish while a sibling was the
  // collapsed row. The node we just hid counts as hidden.
  function levelSpent(level) {
    var kids = level.children;
    var any = false;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (isHidden(k)) {
        any = true;
        continue;
      }
      if (!headerish(k)) return false;
    }
    return any;
  }

  // Fold an emptied List, then its header + wrappers, up to (and only
  // reaching) the Shopify section host when nothing else is left in it.
  function collapseRow(scope) {
    var list = scope.closest('[data-atom-type="list"]');
    if (!list || isHidden(list) || !rowEmpty(list)) return;
    var host = scope.closest('[id^="shopify-section-"]');
    collapse(list);
    var node = list.parentElement;
    while (node && node !== host && node !== document.body) {
      if (!levelSpent(node)) return;
      var isSectionRoot = node.getAttribute("data-atom-type") === "section";
      collapse(node);
      if (isSectionRoot) {
        if (host) collapse(host);
        return;
      }
      node = node.parentElement;
    }
  }

  class DmProductScope extends HTMLElement {
    connectedCallback() {
      if (simulated()) return;
      if (this.getAttribute("data-scope-source") !== "recommended") return;
      if (this.hasAttribute("data-scope-resolved") || this.__dmPending) return;
      var self = this;
      var anchor = this.getAttribute("data-scope-anchor");
      var key = this.getAttribute("data-scope-key");
      var section = sectionOf(this);
      if (!anchor || !key || !section) {
        // Nothing to ask Shopify (no page product to anchor on): settled
        // empty. Fold after the current task so every sibling has connected.
        this.setAttribute("data-scope-resolved", "");
        Promise.resolve().then(function () {
          collapseRow(self);
        });
        return;
      }
      var root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || "/";
      var intent = this.getAttribute("data-scope-intent") === "complementary" ? "complementary" : "related";
      var url =
        root +
        "recommendations/products?product_id=" + encodeURIComponent(anchor) +
        "&limit=10&intent=" + intent +
        "&section_id=" + encodeURIComponent(section.id);
      this.__dmPending = true;
      fetchSection(url).then(function (doc) {
        self.__dmPending = false;
        var fresh = doc
          ? doc.querySelector('dm-product-scope[data-scope-key="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]')
          : null;
        if (fresh && fresh.hasAttribute("data-scope-filled")) {
          self.innerHTML = fresh.innerHTML;
          // An add-on box (the upsell card's tick) belongs to the PAGE
          // product's add to cart: `collectAddOns` (dm-dropmagic.js) selects
          // it by that id. The recommendations render has no page product
          // (`closest.product` / `product` are not this page's there), so
          // re-stamp it from the anchor, which IS the page product's id.
          var boxes = self.querySelectorAll('dm-checkbox[data-checkbox-action="add-on"]');
          for (var b = 0; b < boxes.length; b++) {
            boxes[b].setAttribute("data-dm-product-id", anchor);
          }
          self.setAttribute("data-scope-filled", "");
          var handle = fresh.getAttribute("data-scope-product");
          if (handle) self.setAttribute("data-scope-product", handle);
          self.hidden = false;
        }
        self.setAttribute("data-scope-resolved", "");
        refreshCarousel(self);
        if (self.hidden) collapseRow(self);
      });
    }
  }

  if (!customElements.get("dm-product-scope")) {
    customElements.define("dm-product-scope", DmProductScope);
  }
})();
