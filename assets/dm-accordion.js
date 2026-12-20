/**
 * Dropmagic Accordion — single source of truth for both surfaces.
 *
 * - Storefront: loaded via Liquid `<script src>` in `dm-page.liquid`.
 * - Editor canvas: `?raw`-imported in
 *   `src/components/builder/canvas/runtime-scripts.ts` and injected as
 *   inline `<script>.textContent` into the iframe doc.
 *
 * Defines two custom elements:
 *   - `<dm-accordion-item>` — hydrates initial open state from the
 *     `data-accordion-item-open="true"` attribute set by the
 *     transpiler/renderer at the schema-default level.
 *   - `<dm-accordion-trigger>` — click handler that toggles the
 *     containing item's `.dm-accordion-item--open` class. Honors the
 *     parent accordion's `data-accordion-multiple` attribute (single-
 *     open by default — clicking closes every other open item first;
 *     `"true"` lets multiple stay open).
 *
 * Keyboard + screen-reader contract (both surfaces, derived — nothing in
 * the markup): the trigger is `role=button`, focusable, `aria-expanded`,
 * `aria-controls` → its content (`role=region`, `aria-labelledby` → the
 * trigger). Enter / Space toggle. A closed panel is `inert` so its links
 * can't be tabbed into while invisible (not in the edit canvas, where the
 * merchant must still reach it). The item OBSERVES its own `class`, so the
 * ARIA follows whoever toggles `dm-accordion-item--open` — this file, the
 * builder's toggle-preview action, React.
 *
 * `<dm-accordion>` itself is intentionally NOT defined as a class — it
 * holds no behavior, only the `data-accordion-multiple` attribute that
 * the trigger reads at click time. Leaving it as an undefined custom
 * element is fine (browsers treat it as `HTMLUnknownElement`, all
 * styling + DOM querying works regardless).
 *
 * Plain ES2017, no transpilation. IIFE-wrapped. Idempotent (re-running
 * is a no-op).
 */
(function () {
  if (window.__dmAccordionInit) return;
  window.__dmAccordionInit = true;

  var uid = 0;
  function ensureId(el, prefix) {
    if (!el.id) el.id = prefix + "-" + ++uid;
    return el.id;
  }
  function setAttr(el, k, v) {
    if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }
  function editing() {
    return document.documentElement.hasAttribute('data-dm-edit');
  }
  function ownTrigger(item) {
    return item.querySelector(':scope > dm-accordion-trigger');
  }
  function ownContent(item) {
    return item.querySelector(':scope > dm-accordion-content');
  }

  // Derive the trigger/content ARIA from the item's open class.
  function syncItem(item) {
    var trigger = ownTrigger(item);
    var content = ownContent(item);
    var open = item.classList.contains('dm-accordion-item--open');
    if (trigger) {
      setAttr(trigger, 'role', 'button');
      setAttr(trigger, 'tabindex', '0');
      setAttr(trigger, 'aria-expanded', open ? 'true' : 'false');
    }
    if (content) {
      setAttr(content, 'role', 'region');
      if (open || editing()) content.removeAttribute('inert');
      else setAttr(content, 'inert', '');
    }
    if (trigger && content) {
      setAttr(trigger, 'aria-controls', ensureId(content, 'dm-acc-panel'));
      setAttr(content, 'aria-labelledby', ensureId(trigger, 'dm-acc-trigger'));
    }
  }

  class DmAccordionItem extends HTMLElement {
    connectedCallback() {
      if (this.getAttribute('data-accordion-item-open') === 'true') {
        this.classList.add('dm-accordion-item--open');
      }
      var item = this;
      if (!this._dmObserver) {
        // `class` → open state; childList → trigger/content mounted after
        // the item (React, Liquid streaming).
        this._dmObserver = new MutationObserver(function () {
          syncItem(item);
        });
        this._dmObserver.observe(this, {
          attributes: true,
          attributeFilter: ['class'],
          childList: true,
        });
      }
      syncItem(this);
      queueMicrotask(function () {
        syncItem(item);
      });
    }
    disconnectedCallback() {
      if (this._dmObserver) {
        this._dmObserver.disconnect();
        this._dmObserver = null;
      }
    }
  }

  class DmAccordionTrigger extends HTMLElement {
    connectedCallback() {
      this.addEventListener('click', this._onClick);
      this.addEventListener('keydown', this._onKey);
      var item = this.closest('dm-accordion-item');
      if (item) syncItem(item);
    }
    disconnectedCallback() {
      this.removeEventListener('click', this._onClick);
      this.removeEventListener('keydown', this._onKey);
    }
    _onKey = (e) => {
      if (editing()) return;
      if (e.target !== this) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        this.click();
      }
    };
    _onClick = () => {
      const item = this.closest('dm-accordion-item');
      if (!item) return;
      const accordion = item.closest('dm-accordion');
      const isOpen = item.classList.contains('dm-accordion-item--open');
      // Single-open mode (default): close every other open item before
      // toggling the clicked one. `data-accordion-multiple="true"` opts
      // into multi-open.
      if (
        accordion &&
        accordion.getAttribute('data-accordion-multiple') !== 'true' &&
        !isOpen
      ) {
        accordion
          .querySelectorAll('dm-accordion-item.dm-accordion-item--open')
          .forEach((sibling) => {
            if (sibling !== item) {
              sibling.classList.remove('dm-accordion-item--open');
            }
          });
      }
      item.classList.toggle('dm-accordion-item--open');
    };
  }

  customElements.define('dm-accordion-item', DmAccordionItem);
  customElements.define('dm-accordion-trigger', DmAccordionTrigger);
})();
