/**
 * dm-load-more.js — `<dm-load-more>`: pages the collection it wraps. One file
 * for both surfaces (storefront `<script src>` in dm-head.liquid; editor via
 * `canvas/runtime-scripts.ts`).
 *
 * Children: the collection (a List in grid / stack layout or a Group grid)
 * and the trigger — the last direct child Button (`[data-atom-type=button]`).
 * Items = the collection's direct children minus carousel chrome. The first
 * `data-load-more-size` items show; each trigger click reveals one more page;
 * the trigger hides (`data-load-more-done`) once all show. A carousel List
 * pages itself → everything shows and the trigger hides.
 *
 * Edit canvas (`data-dm-edit`): nothing is hidden (the merchant designs every
 * item) and the trigger stays visible. Items are hidden with the `hidden`
 * attribute, never moved, so React's tree is untouched.
 *
 * "Is it a carousel" is read off the List's own layout for the CURRENT
 * viewport (`data-list-desktop` / `data-list-mobile`), not only off the DOM
 * dm-list.js builds: a product gallery is a grid on desktop and swipes on
 * phones, and if this ran before dm-list morphed the grid (or a resize
 * crossed 768px) the paged-out photos became hidden slides. Crossing the
 * breakpoint re-syncs every instance.
 * Plain ES2017, IIFE-wrapped, idempotent.
 */
(function () {
  if (window.__dmLoadMoreInit) return;
  window.__dmLoadMoreInit = true;

  var CHROME = ".dm-arrow-group, .swiper-pagination, .dm-thumbs, .swiper-button-prev, .swiper-button-next";
  var PHONE = window.matchMedia ? window.matchMedia("(max-width: 768px)") : null;

  /** The collection pages itself at this width: a List laid out (or set to
   *  lay out here) as a carousel. Defaults mirror dm-list.js. */
  function swipes(c) {
    if (!c) return false;
    if (c.getAttribute("data-list-layout") === "carousel" || c.querySelector(".dm-carousel-track, .swiper-wrapper")) return true;
    if (!c.hasAttribute("data-list-desktop") && !c.hasAttribute("data-list-mobile")) return false;
    var phone = !!(PHONE && PHONE.matches);
    var layout = c.getAttribute(phone ? "data-list-mobile" : "data-list-desktop") || (phone ? "carousel" : "group");
    return layout === "carousel";
  }

  function editing() {
    return document.documentElement.hasAttribute("data-dm-edit");
  }

  class DmLoadMore extends HTMLElement {
    connectedCallback() {
      var self = this;
      this._shown = 0;
      if (!this._wired) {
        this._wired = true;
        this.addEventListener("click", function (e) {
          var t = e.target;
          var trigger = self._trigger();
          if (!trigger || !t || !trigger.contains(t)) return;
          e.preventDefault();
          if (editing()) return;
          self._shown += self._size();
          self.sync();
          // Keep the shopper's place: focus the first newly shown item.
          var items = self._items();
          var next = items[self._shown - self._size()];
          if (next && next.focus) {
            if (!next.hasAttribute("tabindex")) next.setAttribute("tabindex", "-1");
            next.focus({ preventScroll: true });
          }
        });
      }
      this._observer = new MutationObserver(function () {
        self.sync();
      });
      this._observer.observe(this, { childList: true, attributes: true, attributeFilter: ["data-load-more-size"] });
      queueMicrotask(function () {
        self.sync();
      });
    }

    disconnectedCallback() {
      if (this._observer) this._observer.disconnect();
    }

    _size() {
      var n = parseInt(this.getAttribute("data-load-more-size") || "6", 10);
      return n > 0 ? n : 6;
    }

    _trigger() {
      var kids = this.children;
      for (var i = kids.length - 1; i >= 0; i--) {
        if (kids[i].getAttribute("data-atom-type") === "button") return kids[i];
      }
      return null;
    }

    _collection() {
      var trigger = this._trigger();
      var kids = this.children;
      for (var i = 0; i < kids.length; i++) if (kids[i] !== trigger) return kids[i];
      return null;
    }

    _items() {
      var c = this._collection();
      if (!c) return [];
      return Array.prototype.filter.call(c.children, function (el) {
        return !el.matches(CHROME) && el.tagName !== "TEMPLATE" && el.tagName !== "SCRIPT";
      });
    }

    sync() {
      if (this._observer) this._observer.takeRecords();
      var c = this._collection();
      var trigger = this._trigger();
      var carousel = swipes(c);
      var items = carousel ? [] : this._items();
      if (!this._shown) this._shown = this._size();
      var edit = editing();
      // Items this instance paged out, wherever they sit now: a List that
      // turned carousel moved them into its track, so they are no longer the
      // collection's children — show them all again.
      var paged = this._paged || [];
      this._paged = [];
      for (var p = 0; p < paged.length; p++) if (items.indexOf(paged[p]) < 0) paged[p].hidden = false;
      for (var i = 0; i < items.length; i++) {
        var hide = !edit && i >= this._shown;
        if (items[i].hidden !== hide) items[i].hidden = hide;
        if (hide) this._paged.push(items[i]);
      }
      var done = carousel || (!edit && this._shown >= items.length);
      if (done) this.setAttribute("data-load-more-done", "");
      else this.removeAttribute("data-load-more-done");
      if (trigger) trigger.setAttribute("aria-hidden", done ? "true" : "false");
      if (!this.hasAttribute("data-load-more-ready")) this.setAttribute("data-load-more-ready", "");
      if (this._observer) this._observer.takeRecords();
    }
  }

  if (!customElements.get("dm-load-more")) customElements.define("dm-load-more", DmLoadMore);

  if (PHONE) {
    var resync = function () {
      var all = document.querySelectorAll("dm-load-more");
      for (var i = 0; i < all.length; i++) if (all[i].sync) all[i].sync();
    };
    if (PHONE.addEventListener) PHONE.addEventListener("change", resync);
    else if (PHONE.addListener) PHONE.addListener(resync);
  }
})();
