/**
 * Dropmagic Option Dropdown — `<dm-dropdown>` custom element.
 * Single source of truth for both surfaces (storefront `<script src>` +
 * editor `?raw` import — see `src/components/builder/AGENTS.md` "Atom
 * interactivity").
 *
 * Responsibilities (emit-only — per the centralized-reception rule):
 *   - Per-instance click handler (added in `connectedCallback`):
 *       - Trigger click: toggle this dropdown's `data-dropdown-menu`
 *         `data-state` open/closed. Close any other open OptionDropdown
 *         menus on the page first (single-menu-open model).
 *       - Item click: flip `data-active="true"` on the clicked item +
 *         false on siblings within THIS dropdown. Emit
 *         `dm:option-selected` with `{productId, optionName, value}`.
 *         Close the menu.
 *   - Document-level concerns (module-scoped):
 *       - Outside click → close all open menus.
 *       - ESC → close all open menus.
 *
 * Reactions (price update, carousel slide, trigger label sync, per-card
 * recompute) live in `dm-dropmagic.js`'s `syncVariants`. This file only
 * EMITS — it never mutates other product-scoped DOM directly.
 *
 * Keyboard + screen reader (select-only listbox, both surfaces): the native
 * `<button>` trigger carries `aria-haspopup="listbox"`, `aria-expanded` and
 * `aria-controls`; the `<ul role=listbox>` is named by the option. Opening
 * (click, Enter, Space, ArrowDown/Up) moves focus to the selected option;
 * arrows / Home / End move between options, Enter / Space pick (the same
 * click path), Escape closes, Tab closes. Focus returns to the trigger.
 */
(function () {
  if (window.__dmDropdownInit) return;
  window.__dmDropdownInit = true;

  function closeAllMenus() {
    document
      .querySelectorAll(
        "dm-dropdown [data-dropdown-menu][data-state='open']",
      )
      .forEach(function (menu) {
        menu.setAttribute("data-state", "closed");
        var trigger =
          menu.parentElement &&
          menu.parentElement.querySelector("[data-dropdown-trigger]");
        if (trigger) {
          trigger.setAttribute("data-state", "closed");
          trigger.setAttribute("aria-expanded", "false");
        }
      });
  }

  var uid = 0;
  function setAttr(el, k, v) {
    if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }
  function editing() {
    return document.documentElement.hasAttribute("data-dm-edit");
  }
  function ownTrigger(dd) {
    var t = dd.querySelector("[data-dropdown-trigger]");
    return t && t.closest("dm-dropdown") === dd ? t : null;
  }
  function ownMenu(dd) {
    var m = dd.querySelector("[data-dropdown-menu]");
    return m && m.closest("dm-dropdown") === dd ? m : null;
  }
  function ownItems(dd) {
    return Array.prototype.filter.call(
      dd.querySelectorAll("[data-dropdown-item]"),
      function (it) {
        return it.closest("dm-dropdown") === dd;
      },
    );
  }
  // ARIA wiring derived from the markup (ids, popup relation, names).
  function syncAria(dd) {
    var trigger = ownTrigger(dd);
    var menu = ownMenu(dd);
    if (!trigger || !menu) return;
    if (!menu.id) menu.id = "dm-dd-menu-" + ++uid;
    setAttr(trigger, "aria-haspopup", "listbox");
    setAttr(trigger, "aria-controls", menu.id);
    setAttr(
      trigger,
      "aria-expanded",
      menu.getAttribute("data-state") === "open" ? "true" : "false",
    );
    var name = dd.getAttribute("data-option-name");
    if (name) setAttr(menu, "aria-label", name);
    ownItems(dd).forEach(function (it) {
      setAttr(it, "role", "option");
      setAttr(it, "tabindex", "-1");
      setAttr(
        it,
        "aria-selected",
        it.getAttribute("data-active") === "true" ? "true" : "false",
      );
    });
  }
  function focusItem(dd, which) {
    var items = ownItems(dd);
    if (!items.length) return;
    var active = items.filter(function (it) {
      return it.getAttribute("data-active") === "true";
    })[0];
    var target =
      which === "first"
        ? items[0]
        : which === "last"
          ? items[items.length - 1]
          : active || items[0];
    target.focus();
  }

  class DmDropdown extends HTMLElement {
    connectedCallback() {
      this.addEventListener("click", this._onClick);
      this.addEventListener("keydown", this._onKey);
      var dd = this;
      if (!this._dmObserver) {
        var queued = false;
        this._dmObserver = new MutationObserver(function () {
          if (queued) return;
          queued = true;
          queueMicrotask(function () {
            queued = false;
            syncAria(dd);
          });
        });
        this._dmObserver.observe(this, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-state", "data-active"],
        });
      }
      syncAria(this);
    }
    disconnectedCallback() {
      this.removeEventListener("click", this._onClick);
      this.removeEventListener("keydown", this._onKey);
      if (this._dmObserver) {
        this._dmObserver.disconnect();
        this._dmObserver = null;
      }
    }
    _open() {
      var menu = ownMenu(this);
      var trigger = ownTrigger(this);
      if (!menu || !trigger) return;
      closeAllMenus();
      menu.setAttribute("data-state", "open");
      trigger.setAttribute("data-state", "open");
      trigger.setAttribute("aria-expanded", "true");
    }
    _onKey = (e) => {
      if (editing()) return;
      var target = e.target;
      if (!target || !target.closest || target.closest("dm-dropdown") !== this) return;
      var trigger = ownTrigger(this);
      var menu = ownMenu(this);
      if (!trigger || !menu) return;
      var isOpen = menu.getAttribute("data-state") === "open";
      var dd = this;

      if (target === trigger) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          this._open();
          focusItem(dd, isOpen ? (e.key === "ArrowDown" ? "first" : "last") : "active");
        } else if ((e.key === "Enter" || e.key === " ") && !isOpen) {
          // The native button's own click would open it too; take it here so
          // focus can move into the list in the same gesture.
          e.preventDefault();
          this._open();
          focusItem(dd, "active");
        } else if (e.key === "Escape" && isOpen) {
          closeAllMenus();
        }
        return;
      }

      var item = target.closest("[data-dropdown-item]");
      if (!item) return;
      var items = ownItems(this);
      var i = items.indexOf(item);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        (items[i + 1] || items[i]).focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        (items[i - 1] || items[i]).focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === "End") {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        item.click();
        trigger.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeAllMenus();
        trigger.focus();
      } else if (e.key === "Tab") {
        closeAllMenus();
      }
    };
    _onClick = (e) => {
      var target = e.target;
      if (!target || !target.closest) return;

      // Item click — flip data-active inside THIS dropdown, emit, close.
      var item = target.closest("[data-dropdown-item]");
      if (item && item.closest("dm-dropdown") === this) {
        // Selling-plan dropdown (source=selling_plan): items carry a plan id,
        // no option-name/value. Picking a frequency sets the plan AND
        // activates the containing subscribe card (vs the one-time card).
        var spId = item.getAttribute("data-selling-plan-id");
        if (spId != null) {
          var sibsSP = this.querySelectorAll("[data-dropdown-item]");
          for (var sp = 0; sp < sibsSP.length; sp++) {
            var mSP = sibsSP[sp] === item;
            sibsSP[sp].setAttribute("data-active", mSP ? "true" : "false");
            sibsSP[sp].setAttribute("aria-selected", mSP ? "true" : "false");
          }
          var labelSP = this.querySelector("[data-dropdown-trigger-label]");
          var contentSP = item.querySelector("[data-dropdown-item-content]");
          if (labelSP && contentSP) labelSP.innerHTML = contentSP.innerHTML;
          // Activate the parent subscribe card within the picker.
          var spCard = this.closest("[data-option-picker-item]");
          var spPicker = this.closest("dm-selling-plan-picker");
          var spProductId =
            (spCard && spCard.getAttribute("data-dm-product-id")) ||
            (spPicker && spPicker.getAttribute("data-dm-product-id"));
          if (spPicker && spCard) {
            spPicker
              .querySelectorAll("[data-option-picker-item]")
              .forEach(function (c) {
                c.setAttribute("data-active", c === spCard ? "true" : "false");
              });
            // Reflect the chosen frequency on the card so its bound price
            // (selling_plan.price/compare/savings) re-renders for THIS plan —
            // syncVariants prices each card by its data-selling-plan-id.
            spCard.setAttribute("data-selling-plan-id", spId);
          }
          if (window.dropmagic && spProductId) {
            window.dropmagic.setSellingPlan(spProductId, Number(spId));
          }
          closeAllMenus();
          return;
        }

        var productId = item.getAttribute("data-dm-product-id");
        var optionName = item.getAttribute("data-variant-option-name");
        var value = item.getAttribute("data-variant-value");
        if (productId && optionName && value != null) {
          var siblings = this.querySelectorAll("[data-dropdown-item]");
          for (var i = 0; i < siblings.length; i++) {
            var match = siblings[i] === item;
            siblings[i].setAttribute("data-active", match ? "true" : "false");
            siblings[i].setAttribute(
              "aria-selected",
              match ? "true" : "false",
            );
          }
          if (window.dropmagic) {
            window.dropmagic.emit("dm:option-selected", {
              productId: productId,
              optionName: optionName,
              value: value,
            });
          }
        }
        closeAllMenus();
        return;
      }

      // Trigger click — toggle menu (closing any other open menu first).
      var trigger = target.closest("[data-dropdown-trigger]");
      if (trigger && trigger.closest("dm-dropdown") === this) {
        var menu = this.querySelector("[data-dropdown-menu]");
        if (!menu) return;
        var isOpen = menu.getAttribute("data-state") === "open";
        closeAllMenus();
        if (!isOpen) this._open();
      }
    };
  }

  customElements.define("dm-dropdown", DmDropdown);

  // Document-level: any click that's NOT inside a dropdown closes all
  // open menus. ESC same behavior. Listeners stay module-scoped because
  // the concern is page-global, not per-instance.
  document.addEventListener("click", function (e) {
    var target = e.target;
    if (!target || !target.closest) {
      closeAllMenus();
      return;
    }
    // Click was inside a dropdown — the element's own handler decides
    // what to do. We only close here when the click hits anything else.
    if (!target.closest("dm-dropdown")) {
      closeAllMenus();
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeAllMenus();
  });
})();
