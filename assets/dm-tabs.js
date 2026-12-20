/**
 * Dropmagic Tabs — single source of truth for both surfaces.
 *
 * - Storefront: loaded via Liquid `<script src>` in `dm-page.liquid`.
 * - Editor canvas: `?raw`-imported in
 *   `src/components/builder/canvas/runtime-scripts.ts` and injected as
 *   inline `<script>.textContent` into the iframe doc.
 *
 * Defines two custom elements:
 *   - `<dm-tabs>` — on connect, activates the initial tab (explicit
 *     `data-tabs-default-value` if present, otherwise the first
 *     `<dm-tabs-trigger>`). Skips already-active tabs so user clicks
 *     aren't clobbered when the element re-attaches.
 *   - `<dm-tabs-trigger>` — click handler that activates `data-tabs-value`
 *     across the nearest `<dm-tabs>` (matching triggers + panels).
 *
 * Keyboard + screen-reader contract (derived on both surfaces): the list is
 * `role=tablist` (+ `aria-orientation`), triggers `role=tab` with
 * `aria-selected`, `aria-controls` and a roving tabindex (only the active
 * tab is a tab stop), panels `role=tabpanel` + `aria-labelledby`. Arrow keys
 * (Left/Right, or Up/Down when vertical) + Home/End move AND activate
 * (automatic activation); Enter/Space activate. Re-derived after every
 * activation and on child changes, so it follows React in the canvas.
 *
 * Overflow (opt-in, `data-tabs-overflow="scroll"` on `<dm-tabs>`, and the
 * default row with no attribute on phones ≤ 768px): the list
 * is a real scroller. `measure()` stamps `data-tabs-more` on the list —
 * "left", "right", "left right" or absent — from its scroll position, and CSS
 * fades the edge(s) that hide more tabs (dm-theme.css § Tabs scroller);
 * `reveal()` brings the activated tab fully into view by scrolling the LIST
 * only (never `scrollIntoView`, which would also move the page on first
 * paint). On desktop, a row without the attribute runs none of this.
 *
 * Scoped activation: `el.closest('dm-tabs') === tabs` filters out nested
 * tabs so a click in an inner tabs panel doesn't bleed into the outer.
 *
 * Plain ES2017, no transpilation. IIFE-wrapped. Idempotent.
 */
(function () {
  if (window.__dmTabsInit) return;
  window.__dmTabsInit = true;

  var uid = 0;
  function ensureId(el, prefix) {
    if (!el.id) el.id = prefix + '-' + ++uid;
    return el.id;
  }
  function setAttr(el, k, v) {
    if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }
  function owned(tabs, selector) {
    return Array.prototype.filter.call(
      tabs.querySelectorAll(selector),
      function (el) {
        return el.closest('dm-tabs') === tabs;
      },
    );
  }

  // ── Overflow scroller (opt-in; the default row on phones) ──────────────
  // A phone (the same 768px line as dm-theme.css) treats the default row (no
  // `data-tabs-overflow`) as a scroller too: a cut tab row there must say it
  // scrolls (catalog audit 2026-11-20). `wrap` and vertical rows never do.
  function phone(tabs) {
    var w = (tabs.ownerDocument && tabs.ownerDocument.defaultView) || window;
    return !!(w.matchMedia && w.matchMedia('(max-width: 768px)').matches);
  }
  function scrolls(tabs) {
    if (tabs.getAttribute('data-tabs-orientation') === 'vertical') return false;
    var mode = tabs.getAttribute('data-tabs-overflow');
    return mode === 'scroll' || (!mode && phone(tabs));
  }
  // Rows worth watching: any horizontal row that may become a scroller when
  // the window crosses the phone line (`measure` re-reads `scrolls`).
  function watched(tabs) {
    if (tabs.getAttribute('data-tabs-orientation') === 'vertical') return false;
    var mode = tabs.getAttribute('data-tabs-overflow');
    return mode === 'scroll' || !mode;
  }
  // The fade a tab must clear to count as fully in view (px; the CSS fade is
  // `--dm-tabs-fade-size`, 28px by default).
  var FADE = 28;

  // Which edges hide more tabs. Physical sides: `scrollLeft` runs 0 → max in
  // LTR and −max → 0 in RTL, so the hidden width on the left is measured from
  // the row's own minimum.
  function measure(tabs) {
    owned(tabs, 'dm-tabs-list').forEach(function (list) {
      var more = '';
      if (scrolls(tabs)) {
        var max = list.scrollWidth - list.clientWidth;
        if (max > 1) {
          var rtl = getComputedStyle(list).direction === 'rtl';
          var left = rtl ? list.scrollLeft + max : list.scrollLeft;
          if (left > 1) more = 'left';
          if (left < max - 1) more = more ? more + ' right' : 'right';
        }
      }
      if (more) setAttr(list, 'data-tabs-more', more);
      else if (list.hasAttribute('data-tabs-more')) list.removeAttribute('data-tabs-more');
    });
  }

  // Scroll the list (only the list) until `trigger` is clear of both fades.
  function reveal(tabs, trigger, smooth) {
    if (!scrolls(tabs) || !trigger) return;
    var list = trigger.closest('dm-tabs-list');
    if (!list || list.scrollWidth - list.clientWidth <= 1) return;
    var lr = list.getBoundingClientRect();
    var tr = trigger.getBoundingClientRect();
    var delta = 0;
    if (tr.left < lr.left + FADE) delta = tr.left - lr.left - FADE;
    else if (tr.right > lr.right - FADE) delta = tr.right - lr.right + FADE;
    if (!delta) return;
    var calm =
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (list.scrollBy) {
      list.scrollBy({ left: delta, behavior: smooth && !calm ? 'smooth' : 'auto' });
    } else {
      list.scrollLeft += delta;
    }
  }

  // ARIA from the `dm-tabs--active` classes the activation writes.
  function sync(tabs) {
    if (!tabs) return;
    var vertical = tabs.getAttribute('data-tabs-orientation') === 'vertical';
    owned(tabs, 'dm-tabs-list').forEach(function (list) {
      setAttr(list, 'role', 'tablist');
      setAttr(list, 'aria-orientation', vertical ? 'vertical' : 'horizontal');
    });
    var panels = owned(tabs, 'dm-tabs-panel[data-tabs-value]');
    var triggers = owned(tabs, 'dm-tabs-trigger[data-tabs-value]');
    var anyActive = triggers.some(function (t) {
      return t.classList.contains('dm-tabs--active');
    });
    triggers.forEach(function (trigger, i) {
      var active = trigger.classList.contains('dm-tabs--active');
      setAttr(trigger, 'role', 'tab');
      setAttr(trigger, 'aria-selected', active ? 'true' : 'false');
      setAttr(trigger, 'tabindex', active || (!anyActive && i === 0) ? '0' : '-1');
      var panel = null;
      for (var p = 0; p < panels.length; p++) {
        if (panels[p].dataset.tabsValue === trigger.dataset.tabsValue) {
          panel = panels[p];
          break;
        }
      }
      if (panel) {
        setAttr(trigger, 'aria-controls', ensureId(panel, 'dm-tab-panel'));
        setAttr(panel, 'aria-labelledby', ensureId(trigger, 'dm-tab'));
      }
    });
    panels.forEach(function (panel) {
      setAttr(panel, 'role', 'tabpanel');
      setAttr(panel, 'tabindex', '0');
    });
    measure(tabs);
  }

  // `smooth`: a shopper's pick glides the row; the first paint jumps.
  function activate(tabs, value, smooth) {
    if (!tabs || !value) return;
    var picked = null;
    tabs.querySelectorAll('[data-tabs-value]').forEach(function (el) {
      var tag = el.tagName.toLowerCase();
      if (tag !== 'dm-tabs-trigger' && tag !== 'dm-tabs-panel') return;
      if (el.closest('dm-tabs') !== tabs) return;
      var on = el.dataset.tabsValue === value;
      el.classList.toggle('dm-tabs--active', on);
      if (on && tag === 'dm-tabs-trigger' && !picked) picked = el;
    });
    sync(tabs);
    reveal(tabs, picked, smooth);
  }

  class DmTabs extends HTMLElement {
    connectedCallback() {
      // Defer one microtask so the children (triggers + panels) have
      // been hydrated by the renderer (json-render in editor, Liquid in
      // storefront) before we read them. Without this, the first trigger
      // query can race against the parent's DOM construction.
      queueMicrotask(() => this._activateInitial());
      if (!this._dmObserver) {
        var tabs = this;
        var queued = false;
        // Triggers / panels added later (canvas edits) get their roles too.
        this._dmObserver = new MutationObserver(function () {
          if (queued) return;
          queued = true;
          queueMicrotask(function () {
            queued = false;
            sync(tabs);
          });
        });
        this._dmObserver.observe(this, { childList: true, subtree: true });
      }
      this._watchOverflow();
    }
    disconnectedCallback() {
      if (this._dmObserver) {
        this._dmObserver.disconnect();
        this._dmObserver = null;
      }
      this._unwatchOverflow();
    }
    // The canvas flips the prop on a live element.
    static get observedAttributes() {
      return ['data-tabs-overflow'];
    }
    attributeChangedCallback() {
      if (!this.isConnected) return;
      this._watchOverflow();
      measure(this);
    }
    // Scroller mode: keep `data-tabs-more` in step with the row's scroll
    // position and width (and with the phone line, via the resize). A `wrap`
    // or vertical Tabs attaches nothing.
    _watchOverflow() {
      this._unwatchOverflow();
      if (!watched(this)) return;
      var tabs = this;
      var update = function () {
        measure(tabs);
      };
      // Capture: `scroll` doesn't bubble, and the list may not exist yet.
      this.addEventListener('scroll', update, { capture: true, passive: true });
      this._dmScroll = update;
      if (window.ResizeObserver) {
        this._dmResize = new ResizeObserver(update);
        this._dmResize.observe(this);
        owned(this, 'dm-tabs-list').forEach(function (list) {
          tabs._dmResize.observe(list);
        });
      }
    }
    _unwatchOverflow() {
      if (this._dmScroll) {
        this.removeEventListener('scroll', this._dmScroll, { capture: true });
        this._dmScroll = null;
      }
      if (this._dmResize) {
        this._dmResize.disconnect();
        this._dmResize = null;
      }
    }
    _activateInitial() {
      // Skip if a user has already clicked something — initial activation
      // shouldn't clobber interaction state if the element re-attaches.
      if (
        this.querySelector(
          ':scope dm-tabs-trigger.dm-tabs--active, :scope dm-tabs-panel.dm-tabs--active',
        )
      ) {
        sync(this);
        return;
      }
      var explicit = this.dataset.tabsDefaultValue;
      var value = explicit && explicit !== '' ? explicit : null;
      if (!value) {
        var firstTrigger = this.querySelector(
          'dm-tabs-trigger[data-tabs-value]',
        );
        value = firstTrigger ? firstTrigger.dataset.tabsValue : null;
      }
      activate(this, value);
      sync(this);
    }
  }

  class DmTabsTrigger extends HTMLElement {
    connectedCallback() {
      this.addEventListener('click', this._onClick);
      this.addEventListener('keydown', this._onKey);
    }
    disconnectedCallback() {
      this.removeEventListener('click', this._onClick);
      this.removeEventListener('keydown', this._onKey);
    }
    _onClick = () => {
      var tabs = this.closest('dm-tabs');
      if (!tabs) return;
      activate(tabs, this.dataset.tabsValue, true);
    };
    _onKey = (e) => {
      if (document.documentElement.hasAttribute('data-dm-edit')) return;
      if (e.target !== this) return;
      var tabs = this.closest('dm-tabs');
      if (!tabs) return;
      var vertical = tabs.getAttribute('data-tabs-orientation') === 'vertical';
      var list = owned(tabs, 'dm-tabs-trigger[data-tabs-value]').filter(
        function (t) {
          return t.getClientRects().length > 0;
        },
      );
      var i = list.indexOf(this);
      if (i < 0) return;
      var n = list.length;
      var next = null;
      var prevKey = vertical ? 'ArrowUp' : 'ArrowLeft';
      var nextKey = vertical ? 'ArrowDown' : 'ArrowRight';
      if (e.key === nextKey) next = list[(i + 1) % n];
      else if (e.key === prevKey) next = list[(i - 1 + n) % n];
      else if (e.key === 'Home') next = list[0];
      else if (e.key === 'End') next = list[n - 1];
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        activate(tabs, this.dataset.tabsValue, true);
        return;
      } else return;
      e.preventDefault();
      next.focus();
      activate(tabs, next.dataset.tabsValue, true);
    };
  }

  customElements.define('dm-tabs', DmTabs);
  customElements.define('dm-tabs-trigger', DmTabsTrigger);
})();
