/**
 * dm-list.js — `<dm-list>` custom element. Storefront-only today
 * (the editor has its own React-driven layout switching via
 * `useCanvasBreakpoint`); the script consumes the same `data-*`
 * attribute contract on both sides.
 *
 * Per-instance state machine:
 *   - On connect, read the viewport. If `desktopLayout/mobileLayout`
 *     calls for carousel at the current width (or `bind=product.media`
 *     forces it), build the Swiper DOM around the SSR'd children. If
 *     not, leave the SSR'd CSS-grid alone.
 *   - On window resize (150ms debounce), re-check. Cross the 768px
 *     threshold the wrong way → tear down Swiper + restore the flat
 *     child order. Cross back → re-init.
 *   - On disconnect, destroy Swiper + leave the registry.
 *
 * Single window-resize listener is attached once at module scope; every
 * instance registers itself in `instances` on connect and removes itself
 * on disconnect. Keeps listener count bounded regardless of page churn.
 *
 * Swiper is loaded in `sections/dm-page.liquid` before this script
 * (thanks to `defer` ordering), so `window.Swiper` is available by
 * connect time.
 */
(function () {
  if (window.__dmListInit) return;
  window.__dmListInit = true;

  var BREAKPOINT = 768;
  // Legacy named gaps (pre `--dm-space-*` steps), still on old placed pages.
  var spaceBetweenMap = { none: 0, xs: 4, sm: 8, md: 16, lg: 24, xl: 32 };

  // The live `--dm-spacing` unit in px (a kit density dial, rem-based).
  function spacingUnitPx(el) {
    var raw = (getComputedStyle(el).getPropertyValue("--dm-spacing") || "").trim();
    var n = parseFloat(raw);
    if (!isFinite(n) || n <= 0) return 4;
    if (/rem$/.test(raw)) {
      n *= parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    }
    return n;
  }
  // Swiper's `spaceBetween` from the List `gap` prop: a `--dm-space-*` step
  // name ("4" = 4 units, "0_5", "px"), empty = the "4" default. Reading only
  // the legacy names sent every carousel to 16px whatever the merchant
  // picked (D115). Mirror: `resolveSpacing(gap || "4")` in list/render.tsx.
  function carouselGapPx(el) {
    var g = el.getAttribute("data-list-gap") || "4";
    if (Object.prototype.hasOwnProperty.call(spaceBetweenMap, g)) return spaceBetweenMap[g];
    if (g === "px") return 1;
    var steps = parseFloat(g.replace("_", "."));
    if (!isFinite(steps) || steps < 0) return 0;
    return Math.round(steps * spacingUnitPx(el));
  }
  // Small fixed leading inset (px, ≈ `--dm-space-2`) for full-width LOOP
  // carousels — a peek before the first slide. Loop gets `slidesOffsetBefore`
  // only, never `slidesOffsetAfter` (the trailing offset broke the wrap).
  // Mirror: FULL_WIDTH_LOOP_LEAD_INSET in carousel-layout.tsx.
  var FULL_WIDTH_LOOP_LEAD_INSET = 8;

  // Full-width carousels bleed the `.swiper` viewport to both window edges
  // (dm-theme.css). The gutter offset keeps the first/last slide aligned to the
  // section content edge — measured off the still-bounded host (`<dm-list>`)
  // vs. the full-width `.swiper`. Mirror: computeBleedOffsets in
  // carousel-layout.tsx. Re-run on resize (the host caps at the section
  // max-width, so the gutter can change while the host doesn't).
  function bleedOffsets(hostEl, swiperEl) {
    if (!hostEl || !swiperEl) return { before: 0, after: 0 };
    var h = hostEl.getBoundingClientRect();
    var s = swiperEl.getBoundingClientRect();
    return {
      before: Math.max(0, Math.round(h.left - s.left)),
      after: Math.max(0, Math.round(s.right - h.right)),
    };
  }

  // Every slide already in view: arrows and dots would page through nothing.
  // The host carries `data-carousel-fits` and dm-theme.css hides its chrome.
  // Centred / creative / coverflow carousels always page. A numeric count
  // compares the slides with the per-view count (Swiper writes the current
  // breakpoint's count into `params`); "auto" compares the slides' laid-out
  // extent with the swiper's own box. Mirror: carouselFits in
  // carousel-layout.tsx.
  function carouselFits(sw) {
    var p = sw.params;
    if (p.centeredSlides || (p.effect && p.effect !== "slide")) return false;
    var n = sw.slides ? sw.slides.length : 0;
    if (n <= 1) return true;
    var spv = p.slidesPerView;
    if (typeof spv === "number") return n <= Math.floor(spv + 0.001);
    var gap = typeof p.spaceBetween === "number" ? p.spaceBetween : parseFloat(p.spaceBetween) || 0;
    var sizes = sw.slidesSizesGrid || [];
    var extent = 0;
    for (var i = 0; i < sizes.length; i++) extent += sizes[i];
    extent += gap * Math.max(0, sizes.length - 1);
    return sizes.length === n && extent <= (sw.width || 0) + 1;
  }

  // Mirrors STACKED_VARIANTS / STYLE_FORCES in carousel-layout.tsx.
  // To tweak a preset (or add a style), edit both files in lockstep.
  var STACKED_VARIANTS = {
    subtle: { scale: 0.92, offsetX: "85%", depth: 2, opacity: 1.0 },
    default: { scale: 0.85, offsetX: "78%", depth: 3, opacity: 0.9 },
    dramatic: { scale: 0.7, offsetX: "70%", depth: 4, opacity: 0.7 },
  };
  var STYLE_FORCES = {
    slide: {},
    stacked: { centered: true },
    coverflow: { centered: true },
  };

  // Registry — instances push themselves on connect, splice on disconnect.
  // One shared resize listener iterates this list and calls each
  // instance's `_dmCheckViewport()`.
  var instances = [];
  var resizeTimer = 0;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      for (var i = 0; i < instances.length; i++) {
        instances[i]._dmCheckViewport();
      }
    }, 150);
  });

  /* ── Gallery zoom (`zoom: lightbox` → `data-list-zoom`) ───────────────────
     Opt-in full-screen viewer over the List's OWN photos: a click (or Enter /
     Space) on one opens it large, with previous / next (arrows, ←/→, swipe),
     a close button, Esc and backdrop click. Works for both layouts — a
     carousel's slides and a group's grid / mosaic. ONE overlay per page,
     built on first open and appended to <body> so a transformed ancestor
     (the Swiper track) can't trap its `position: fixed`. Listeners live on
     the List host and on the overlay itself, never on `document`. Stands
     down in the builder's edit canvas (`data-dm-edit`). Focus moves into the
     dialog, stays there (Tab cycles its buttons) and returns to the photo on
     close; the page doesn't scroll while it's open. CSS: dm-theme.css
     § Gallery zoom. */
  var ZOOM_DRAG_PX = 6; // a press that travels further is a swipe, not a click
  var ZOOM_SWIPE_PX = 40; // horizontal travel that pages the open viewer
  // Not the List's photos: the derived thumb strip, carousel chrome, loop
  // clones (pre-v9 Swiper) and anything belonging to a video.
  var ZOOM_SKIP =
    ".dm-thumbs, .dm-arrow-group, .swiper-pagination, .swiper-slide-duplicate, video, [data-media-overlay]";
  var ZOOM_MARKS = ["data-dm-zoomable", "tabindex", "role", "aria-haspopup", "aria-label"];
  var ZOOM_ICONS = {
    close: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>',
  };
  var zoom = null; // the shared overlay, built by zoomBuild()
  // The List host: `<dm-list>` on the storefront, the List's own element in
  // the builder's VIEW canvas (/preview, the preview overlay), where React
  // renders the List and only the zoom of this file runs (`zoomScan`).
  var ZOOM_HOST = "dm-list, [data-atom-type='list']";
  var ZOOM_BTN_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M11 8v6M8 11h6"/></svg>';

  function zoomT(key, fallback) {
    var dm = window.dropmagic;
    var s = dm && dm.t ? dm.t(key) : "";
    return s || fallback;
  }

  function zoomEnabled(host) {
    return (
      host.getAttribute("data-list-zoom") === "lightbox" &&
      !document.documentElement.hasAttribute("data-dm-edit")
    );
  }

  function zoomIsPhoto(host, img) {
    return (
      img.closest(ZOOM_HOST) === host &&
      !img.closest(ZOOM_SKIP) &&
      !!img.getAttribute("src")
    );
  }

  // Make the List's photos openable: zoom-in cursor (CSS keys off the mark),
  // keyboard focus, a button role named for what a press does. Re-run after
  // every layout pass: a carousel re-init re-clones the thumb strip, and the
  // clones would carry the marks.
  function zoomMark(host) {
    var on = zoomEnabled(host);
    var imgs = host.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (img.closest(ZOOM_HOST) !== host) continue;
      var marked = img.hasAttribute("data-dm-zoomable");
      var ok = on && zoomIsPhoto(host, img);
      if (ok && !marked) {
        var alt = img.getAttribute("alt");
        img.setAttribute("data-dm-zoomable", "");
        img.setAttribute("tabindex", "0");
        img.setAttribute("role", "button");
        img.setAttribute("aria-haspopup", "dialog");
        img.setAttribute("aria-label", zoomT("zoomOpen", "Zoom image") + (alt ? ": " + alt : ""));
      } else if (!ok && marked) {
        for (var k = 0; k < ZOOM_MARKS.length; k++) img.removeAttribute(ZOOM_MARKS[k]);
      }
    }
  }

  // The List's photos in slide order, one per src. Swiper v12 loop ROTATES
  // the real slide DOM, so order by the original `data-swiper-slide-index`
  // when the slides carry it (DOM order otherwise).
  function zoomItems(host) {
    var imgs = host.querySelectorAll("img");
    var rows = [];
    for (var i = 0; i < imgs.length; i++) {
      if (!zoomIsPhoto(host, imgs[i])) continue;
      var slide = imgs[i].closest(".swiper-slide");
      var raw = slide ? slide.getAttribute("data-swiper-slide-index") : null;
      var pos = rows.length;
      rows.push({ img: imgs[i], pos: pos, order: raw ? parseInt(raw, 10) || 0 : pos });
    }
    rows.sort(function (a, b) {
      return a.order - b.order || a.pos - b.pos;
    });
    var seen = {};
    var items = [];
    rows.forEach(function (r) {
      var src = r.img.getAttribute("src");
      if (seen[src]) return;
      seen[src] = true;
      items.push({
        src: src,
        srcset: r.img.getAttribute("srcset") || "",
        alt: r.img.getAttribute("alt") || "",
      });
    });
    return items;
  }

  function zoomShow(i) {
    var n = zoom.items.length;
    if (!n) return;
    zoom.index = ((i % n) + n) % n;
    var it = zoom.items[zoom.index];
    var img = zoom.img;
    // srcset BEFORE src, so the browser picks once instead of fetching twice.
    if (it.srcset) {
      img.setAttribute("sizes", "92vw");
      img.setAttribute("srcset", it.srcset);
    } else {
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
    }
    img.setAttribute("src", it.src);
    img.setAttribute("alt", it.alt);
    zoom.count.textContent = n > 1 ? zoom.index + 1 + " / " + n : "";
  }

  function zoomStep(d) {
    if (zoom && zoom.items.length > 1) zoomShow(zoom.index + d);
  }

  function zoomBuild() {
    if (zoom) return zoom;
    var root = document.createElement("div");
    root.className = "dm-zoom";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", zoomT("zoomDialog", "Enlarged image"));
    root.setAttribute("data-state", "closed");
    root.hidden = true;

    var stage = document.createElement("div");
    stage.className = "dm-zoom__stage";
    var img = document.createElement("img");
    img.className = "dm-zoom__img";
    img.setAttribute("draggable", "false");
    img.setAttribute("alt", "");
    stage.appendChild(img);

    var button = function (cls, key, fallback, icon) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "dm-zoom__btn " + cls;
      b.setAttribute("aria-label", zoomT(key, fallback));
      b.innerHTML = icon;
      return b;
    };
    var close = button("dm-zoom__close", "close", "Close", ZOOM_ICONS.close);
    var prev = button("dm-zoom__prev", "zoomPrev", "Previous image", ZOOM_ICONS.prev);
    var next = button("dm-zoom__next", "zoomNext", "Next image", ZOOM_ICONS.next);
    var count = document.createElement("div");
    count.className = "dm-zoom__count";
    count.setAttribute("aria-live", "polite");

    // Close first in DOM order: it's where focus lands and where Tab starts.
    root.appendChild(close);
    root.appendChild(stage);
    root.appendChild(prev);
    root.appendChild(next);
    root.appendChild(count);
    document.body.appendChild(root);

    zoom = {
      root: root,
      stage: stage,
      img: img,
      close: close,
      prev: prev,
      next: next,
      count: count,
      items: [],
      index: 0,
      open: false,
      host: null,
      returnFocus: null,
      lock: null,
      press: null,
      swiped: false,
    };

    close.addEventListener("click", zoomClose);
    prev.addEventListener("click", function () {
      zoomStep(-1);
    });
    next.addEventListener("click", function () {
      zoomStep(1);
    });
    // Backdrop: a click on the dark area (not the photo, not a button). A
    // swipe ends in a click too — swallow that one.
    root.addEventListener("click", function (e) {
      if (zoom.swiped) {
        zoom.swiped = false;
        return;
      }
      if (e.target === root || e.target === stage) zoomClose();
    });
    root.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        zoomClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        zoomStep(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        zoomStep(1);
      } else if (e.key === "Tab") {
        // Keep focus in the dialog: cycle its visible buttons.
        var list = zoom.items.length > 1 ? [close, prev, next] : [close];
        var at = list.indexOf(document.activeElement);
        var to = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : at === -1 || at === list.length - 1 ? 0 : at + 1;
        e.preventDefault();
        list[to].focus({ preventScroll: true });
      }
    });
    // Swipe (touch, pen or a mouse drag) pages; a short drag is ignored.
    stage.addEventListener("pointerdown", function (e) {
      zoom.press = { id: e.pointerId, x: e.clientX, y: e.clientY };
      zoom.swiped = false;
    });
    stage.addEventListener("pointerup", function (e) {
      var p = zoom.press;
      zoom.press = null;
      if (!p || p.id !== e.pointerId) return;
      var dx = e.clientX - p.x;
      var dy = e.clientY - p.y;
      if (Math.abs(dx) > ZOOM_SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
        zoom.swiped = true;
        zoomStep(dx < 0 ? 1 : -1);
      } else if (Math.abs(dx) > ZOOM_DRAG_PX || Math.abs(dy) > ZOOM_DRAG_PX) {
        zoom.swiped = true;
      }
    });
    stage.addEventListener("pointercancel", function () {
      zoom.press = null;
    });
    return zoom;
  }

  function zoomOpen(host, fromImg) {
    // Checked per open, not only at attach: the builder stamps `data-dm-edit`
    // on the canvas <html> from an effect that can land after the boot scan
    // attached the zoom, and the canvas toggles between edit and preview.
    // The edit canvas never zooms: a click there selects the photo.
    if (document.documentElement.hasAttribute("data-dm-edit")) return;
    var items = zoomItems(host);
    if (!items.length) return;
    var ui = zoomBuild();
    var key = fromImg.getAttribute("src");
    var start = 0;
    for (var i = 0; i < items.length; i++) {
      if (items[i].src === key) {
        start = i;
        break;
      }
    }
    ui.items = items;
    ui.host = host;
    if (!ui.open) ui.returnFocus = fromImg;
    ui.root.toggleAttribute("data-zoom-single", items.length < 2);
    zoomShow(start);
    if (!ui.open) {
      // Scroll lock: the page stays where it was; the scrollbar's width is
      // padded back so the layout under the overlay doesn't jump.
      var de = document.documentElement;
      var body = document.body;
      var bar = window.innerWidth - de.clientWidth;
      ui.lock = { html: de.style.overflow, body: body.style.overflow, pad: body.style.paddingRight };
      de.style.overflow = "hidden";
      body.style.overflow = "hidden";
      if (bar > 0) body.style.paddingRight = bar + "px";
    }
    ui.open = true;
    ui.root.hidden = false;
    void ui.root.offsetWidth; // commit the closed state so the fade runs
    ui.root.setAttribute("data-state", "open");
    ui.close.focus({ preventScroll: true });
  }

  function zoomClose() {
    var ui = zoom;
    if (!ui || !ui.open) return;
    ui.open = false;
    ui.root.setAttribute("data-state", "closed");
    if (ui.lock) {
      document.documentElement.style.overflow = ui.lock.html;
      document.body.style.overflow = ui.lock.body;
      document.body.style.paddingRight = ui.lock.pad;
      ui.lock = null;
    }
    var hide = function () {
      if (ui.open) return; // reopened during the fade
      ui.root.hidden = true;
      ui.img.removeAttribute("srcset");
      ui.img.removeAttribute("src");
    };
    var still =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) hide();
    else setTimeout(hide, 200);
    var back = ui.returnFocus;
    ui.returnFocus = null;
    ui.host = null;
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }

  function zoomAttach(host) {
    if (host._dmZoom || !zoomEnabled(host)) return;
    var down = null;
    var onDown = function (e) {
      down = { x: e.clientX, y: e.clientY };
    };
    var onClick = function (e) {
      var img = e.target && e.target.closest ? e.target.closest("img[data-dm-zoomable]") : null;
      var from = down;
      down = null;
      if (!img || !zoomIsPhoto(host, img)) return;
      // A swipe of the carousel ends in a click on the slide: not a zoom.
      if (from && (Math.abs(e.clientX - from.x) > ZOOM_DRAG_PX || Math.abs(e.clientY - from.y) > ZOOM_DRAG_PX)) return;
      if (host.__dmSwiper && host.__dmSwiper.allowClick === false) return;
      e.preventDefault();
      zoomOpen(host, img);
    };
    var onKey = function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var img = e.target;
      if (!img || !img.matches || !img.matches("img[data-dm-zoomable]")) return;
      if (!zoomIsPhoto(host, img)) return;
      e.preventDefault();
      zoomOpen(host, img);
    };
    // Capture: Swiper handles the press on its own element inside the host.
    host.addEventListener("pointerdown", onDown, true);
    host.addEventListener("click", onClick);
    host.addEventListener("keydown", onKey);
    host._dmZoom = { down: onDown, click: onClick, key: onKey };
    zoomMark(host);
  }

  // The stage's zoom affordance (G9): a small round button on the gallery's
  // main photo (top end corner), so the zoom is discoverable without hovering
  // a cursor over it. Every gallery layout (system 3 · B): a carousel (thumbs
  // under / left / right, solo) carries it on its built track and it opens
  // the active slide's photo; a grid / mosaic / stacked column has no single
  // stage, so it rides the CELL of the first photo (the lead tile), never a
  // new grid child. Re-placed after each layout pass (a phone swipe ↔ desktop
  // grid switch moves it). Styled by dm-theme.css § E9 + system 3 · B.
  function zoomStage(host) {
    var track = host.querySelector(".dm-carousel-track");
    if (track && track.closest(ZOOM_HOST) === host) return track;
    var imgs = host.querySelectorAll("img[data-dm-zoomable]");
    for (var i = 0; i < imgs.length; i++) {
      if (!zoomIsPhoto(host, imgs[i])) continue;
      // The photo's cell: its ancestor that is a direct child of the List.
      var cell = imgs[i];
      while (cell.parentElement && cell.parentElement !== host) cell = cell.parentElement;
      return cell.parentElement === host && cell !== imgs[i] ? cell : null;
    }
    return null;
  }
  function zoomStagePhoto(host) {
    var btn = host._dmZoomBtn;
    var cell = btn && btn.parentNode && !btn.parentNode.classList.contains("dm-carousel-track") ? btn.parentNode : null;
    var active = cell || host.querySelector(".swiper-slide-active");
    var imgs = (active || host).querySelectorAll("img[data-dm-zoomable]");
    for (var i = 0; i < imgs.length; i++) if (zoomIsPhoto(host, imgs[i])) return imgs[i];
    return null;
  }
  function zoomButton(host) {
    if (!zoomEnabled(host)) return;
    var stage = zoomStage(host);
    var btn = host._dmZoomBtn;
    if (!stage) {
      if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
      return;
    }
    if (btn && btn.parentNode === stage) return;
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dm-zoom-stage-btn";
      btn.setAttribute("aria-label", zoomT("zoomOpen", "Zoom image"));
      btn.innerHTML = ZOOM_BTN_ICON;
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var img = zoomStagePhoto(host);
        if (img) zoomOpen(host, img);
      });
      host._dmZoomBtn = btn;
    }
    stage.appendChild(btn);
  }

  function zoomDetach(host) {
    var h = host._dmZoom;
    if (!h) return;
    host.removeEventListener("pointerdown", h.down, true);
    host.removeEventListener("click", h.click);
    host.removeEventListener("keydown", h.key);
    delete host._dmZoom;
    if (host._dmZoomBtn) {
      if (host._dmZoomBtn.parentNode) host._dmZoomBtn.parentNode.removeChild(host._dmZoomBtn);
      delete host._dmZoomBtn;
    }
    if (zoom && zoom.open && zoom.host === host) zoomClose();
  }

  class DmList extends HTMLElement {
    connectedCallback() {
      // Gallery zoom first: it serves the plain-grid lists that return early
      // below, and re-attaches when an already-inited list is re-connected.
      zoomAttach(this);
      if (this.dataset.dmInit) return;

      var el = this;
      var desktopLayout = el.getAttribute("data-list-desktop") || "group";
      var mobileLayout = el.getAttribute("data-list-mobile") || "carousel";

      // Skip when NEITHER viewport needs a carousel — pure grid/group is
      // driven by CSS alone. This now includes product-media-bound lists in
      // group mode: the binding decides where the slides come from (Liquid
      // already looped `p.media` into one item per media at SSR), not how
      // they're laid out, so a group-mode media list is a plain CSS grid and
      // never touches Swiper. Mirrors `activeLayout` in list/render.tsx.
      if (desktopLayout !== "carousel" && mobileLayout !== "carousel") {
        // A grid gallery's zoom button (on its lead photo's cell).
        if (this._dmZoom) zoomButton(this);
        return;
      }

      el.dataset.dmInit = "1";

      var slidesPerView =
        parseFloat(el.getAttribute("data-carousel-slides-per-view")) || 3;
      // `0` is the published form of `"auto"` — the shared phone swipe row
      // (SWIPE_AUTO, list/schema.ts): dm-theme.css sizes the cards from
      // `--dm-swipe-peek`. Mirror: list/render.tsx + carousel-layout.tsx.
      var rawSpvSm = el.getAttribute("data-carousel-slides-per-view-sm");
      var isSwipeSm = rawSpvSm != null && rawSpvSm !== "" && parseFloat(rawSpvSm) === 0;
      var slidesPerViewSm = isSwipeSm ? "auto" : parseFloat(rawSpvSm) || 1;
      var spaceBetween = carouselGapPx(el);
      var speed = parseInt(el.getAttribute("data-carousel-speed")) || 300;
      // Playback is a 3-state (none / loop / rewind). Legacy back-compat:
      // "true" -> loop, "false"/absent -> none. `rewind` is never combined
      // with `loop` (Swiper requirement). Mirror: carousel-layout.tsx.
      var playback = el.getAttribute("data-carousel-loop");
      var loop = playback === "loop" || playback === "true";
      var rewind = playback === "rewind";
      var autoplay = el.getAttribute("data-carousel-autoplay") === "true";
      var autoplayDelay =
        parseInt(el.getAttribute("data-carousel-autoplay-delay")) || 3000;
      var pauseOnHover =
        el.getAttribute("data-carousel-pause-on-hover") !== "false";
      var isFullWidth = el.getAttribute("data-list-width") === "full";
      // Non-loop full-width → measured gutter offsets (re-synced on resize).
      // Loop full-width → a small FIXED leading inset only (peek before slide 1;
      // no trailing offset — that broke the loop wrap). Mirror:
      // useMeasuredOffsets in carousel-layout.tsx.
      var useMeasuredOffsets = isFullWidth && !loop;
      // Swipe row on a phone: CSS bleeds the `.swiper` and pads its left by
      // the gutter, so the leading offset is 0 and the trailing one is the
      // measured right gutter (none under loop — it breaks the wrap). Swiper
      // has one offset pair for both breakpoints, so it is re-picked on every
      // resize below. Mirror: `offsetsNow` in carousel-layout.tsx.
      function carouselOffsets(swiperNode) {
        if (swipeOn && window.innerWidth <= BREAKPOINT) {
          // Centred swipe row: Swiper centres the card, nothing to offset.
          if (swipeCenterOn) return { before: 0, after: 0 };
          return { before: 0, after: loop ? 0 : bleedOffsets(el, swiperNode).after };
        }
        if (useMeasuredOffsets) return bleedOffsets(el, swiperNode);
        if (isFullWidth && loop) return { before: FULL_WIDTH_LOOP_LEAD_INSET, after: 0 };
        return { before: 0, after: 0 };
      }

      var carouselStyle = el.getAttribute("data-carousel-style") || "slide";
      if (!STYLE_FORCES[carouselStyle]) carouselStyle = "slide";
      var stackedVariant =
        el.getAttribute("data-carousel-stacked-variant") || "default";
      if (!STACKED_VARIANTS[stackedVariant]) stackedVariant = "default";

      // Direction (responsive). Swiper can't change `direction` per-breakpoint
      // (init-only param), so pick the effective axis at init based on the
      // current viewport. Threshold matches the CSS @media block (max-width
      // 768px) so the JS-driven axis and the CSS layout flip at the same
      // viewport. No viewport-switch re-init on resize — most merchants pick
      // one direction for both viewports; cross-breakpoint changes don't
      // auto-flip without a page reload.
      var directionDesktop =
        el.getAttribute("data-carousel-direction") || "horizontal";
      if (directionDesktop !== "vertical") directionDesktop = "horizontal";
      var directionSm = el.getAttribute("data-carousel-direction-sm") || "";
      if (directionSm !== "horizontal" && directionSm !== "vertical")
        directionSm = "";
      var directionMobile = directionSm || directionDesktop;
      var isMobileViewport =
        typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(max-width: 768px)").matches;
      var effectiveDirection = isMobileViewport
        ? directionMobile
        : directionDesktop;
      // Vertical axis force-coerces style to `slide` — Stacked/Coverflow
      // geometry assumes horizontal axis. Mirror of carousel-layout.tsx.
      if (effectiveDirection === "vertical") {
        carouselStyle = "slide";
      }

      // Thumbnails — derived chrome (mirror: carousel-layout.tsx). The strip
      // is built at init by CLONING the slide DOM (never authored content),
      // and linked to the main instance via Swiper's Thumbs module. Show +
      // position resolve per viewport at init, like `direction` (the strip's
      // Swiper axis is init-only; no re-init on viewport cross).
      var thumbsShowDesktop = el.getAttribute("data-thumbs-show") === "true";
      var thumbsShowSm = el.getAttribute("data-thumbs-show-sm");
      var effThumbsShow = isMobileViewport
        ? thumbsShowSm != null
          ? thumbsShowSm === "true"
          : thumbsShowDesktop
        : thumbsShowDesktop;
      var isSidePos = function (v) {
        return v === "left" || v === "right";
      };
      var thumbsPosSm = el.getAttribute("data-thumbs-position-sm");
      var effThumbsPosRaw =
        isMobileViewport && thumbsPosSm
          ? thumbsPosSm
          : el.getAttribute("data-thumbs-position");
      var effThumbsPos = isSidePos(effThumbsPosRaw) ? effThumbsPosRaw : "under";

      var styleForces = STYLE_FORCES[carouselStyle];
      var effSlidesPerView =
        styleForces.slidesPerView != null
          ? styleForces.slidesPerView
          : slidesPerView;
      var effSlidesPerViewSm =
        styleForces.slidesPerViewMobile != null
          ? styleForces.slidesPerViewMobile
          : slidesPerViewSm;
      // Vertical axis → content-driven slide heights (slidesPerView "auto").
      // A computed per-slide height pins both axes of the slide child and
      // silently defeats a Media's aspect-ratio (1:1 thumbs render
      // off-square). dm-theme.css releases the `height: 100%` child pin for
      // vertical hosts; the merchant slidesPerView knob is horizontal-only.
      // Direction is init-effective (no re-init on viewport cross — see the
      // direction block above), so coerce both breakpoint values together.
      // Mirror: carousel-layout.tsx.
      if (effectiveDirection === "vertical") {
        effSlidesPerView = "auto";
        effSlidesPerViewSm = "auto";
      }
      // The swipe row is a plain horizontal slide track (stacked / coverflow
      // centre their slides → one slide instead). Mirror: `swipeOn` in
      // carousel-layout.tsx.
      var swipeOn =
        isSwipeSm && carouselStyle === "slide" && directionMobile === "horizontal";
      if (isSwipeSm && !swipeOn && effSlidesPerViewSm === "auto" && effectiveDirection !== "vertical") {
        effSlidesPerViewSm = 1;
      }
      // Centering is style-driven only (stacked/coverflow force it) — there
      // is no merchant-facing `centered` setting. Mirror: carousel-layout.tsx.
      var effCentered = styleForces.centered != null ? styleForces.centered : false;
      // The one exception, phones only: the centred swipe row
      // (`swipeAlign: "center"` → `data-list-swipe-align`). The active card
      // sits in the middle of the window with a slice of its neighbours on
      // both sides; dm-theme.css sizes the card. Desktop keeps `effCentered`
      // (the breakpoint entry below). Mirror: `swipeCenterOn` in
      // carousel-layout.tsx.
      var swipeCenterOn =
        swipeOn && el.getAttribute("data-list-swipe-align") === "center";
      var effSpaceBetween =
        styleForces.spaceBetween != null
          ? styleForces.spaceBetween
          : spaceBetween;
      // The swipe row's card width subtracts the slide gap (dm-theme.css);
      // Swiper owns the gap, so hand its px to CSS. Mirror: carousel-layout.tsx.
      el.style.setProperty("--dm-swipe-space", effSpaceBetween + "px");

      var effectConfig = {};
      if (carouselStyle === "stacked") {
        var v = STACKED_VARIANTS[stackedVariant];
        effectConfig.effect = "creative";
        effectConfig.creativeEffect = {
          limitProgress: v.depth,
          prev: {
            translate: ["-" + v.offsetX, 0, 0],
            scale: v.scale,
            opacity: v.opacity,
          },
          next: {
            translate: [v.offsetX, 0, 0],
            scale: v.scale,
            opacity: v.opacity,
          },
        };
      } else if (carouselStyle === "coverflow") {
        effectConfig.effect = "coverflow";
        effectConfig.coverflowEffect = {
          rotate: 25,
          depth: 100,
          stretch: 0,
          slideShadows: false,
        };
      }

      var sw = null;
      var isCarousel = false;
      // The `.swiper` viewport element (built in initCarousel). Held at this
      // scope so the resize path can re-measure the full-width gutter offset.
      var swiperEl = null;
      // Thumbnail strip (built in initCarousel when data-thumbs-show).
      var thumbsSw = null;
      var thumbsStripDiv = null;

      // Chrome (`.dm-arrow-group`, `.swiper-pagination`) is SSR'd by
      // dm-list.liquid so we don't have to string-surgery the arrow SVG
      // at runtime. Capture refs here and split chrome OUT of
      // `originalChildren` — only real slide hosts get wrapped/wrapped-
      // back on init/destroy.
      var arrowGroup = el.querySelector(":scope > .dm-arrow-group");
      var prevBtn = arrowGroup
        ? arrowGroup.querySelector(".swiper-button-prev")
        : null;
      var nextBtn = arrowGroup
        ? arrowGroup.querySelector(".swiper-button-next")
        : null;

      // Both arrows are SSR'd by dm-list.liquid (two `content_for 'block'`
      // calls), so no runtime cloning is needed here. Prev's child is
      // flipped horizontally by a dm-theme.css rule
      // (`.dm-arrow-group .swiper-button-prev > *`), shared with the
      // React render path in carousel-layout.tsx.
      //
      // Arrow Buttons publish as `<a href="#">` — cancel the hash-jump so a
      // click only drives Swiper's navigation, not a scroll-to-top.
      if (arrowGroup) {
        arrowGroup.addEventListener("click", function (e) {
          e.preventDefault();
        });
        // And stop them being `#` links at all (crawlers, screen readers,
        // the catalog review's dead-link check): a control, named by side.
        [prevBtn, nextBtn].forEach(function (b, k) {
          var a = b && b.querySelector('a[href="#"]');
          if (!a) return;
          a.removeAttribute("href");
          a.setAttribute("role", "button");
          a.setAttribute("tabindex", "0");
          if (!a.getAttribute("aria-label")) a.setAttribute("aria-label", k ? "Next" : "Previous");
        });
      }

      // Pagination is SSR'd either as a direct-child sibling (independent
      // dots) OR nested inside `.dm-arrow-group` when arrows + dots co-locate
      // at the same corner (dm-list.liquid `co_located`). Find it either way
      // and remember which shape it is — a `:scope >` query alone misses the
      // nested case and Swiper would bind bullets to a stray element, leaving
      // the co-located dots empty. Mirror: carousel-layout.tsx `coLocated`.
      var coLocatedPag = arrowGroup
        ? arrowGroup.querySelector(":scope > .swiper-pagination")
        : null;
      var pagEl = coLocatedPag || el.querySelector(":scope > .swiper-pagination");
      var isPagCoLocated = !!coLocatedPag;
      var originalChildren = Array.from(el.children).filter(function (c) {
        return c !== arrowGroup && c !== pagEl;
      });

      function initCarousel() {
        if (isCarousel) return;
        isCarousel = true;
        el.setAttribute("data-list-layout", "carousel");

        // Inner track wrapper — mirrors React's `.dm-carousel-track`.
        // Horizontal: relative + 100% width — content drives natural height.
        // Vertical: absolute fill — host contributes 0 to flex-row natural
        // height so a sibling (main carousel in thumb-strip pattern)
        // determines the row height. Mirror: carousel-layout.tsx.
        var isVerticalEff = effectiveDirection === "vertical";
        var trackDiv = document.createElement("div");
        trackDiv.className = "dm-carousel-track";
        if (isVerticalEff) {
          trackDiv.style.position = "absolute";
          trackDiv.style.inset = "0";
        } else {
          trackDiv.style.position = "relative";
          trackDiv.style.width = "100%";
        }

        var swiperDiv = document.createElement("div");
        swiperEl = swiperDiv;
        swiperDiv.className = "swiper";
        swiperDiv.style.width = "100%";
        if (isVerticalEff) swiperDiv.style.height = "100%";
        // Match React's overflow rules — clip BOTH axes so off-screen
        // slides don't cause page scroll. `overflowClipMargin` only takes
        // effect when both axes are `clip`; a `clip` + `visible` mix makes
        // the browser drop the margin and clip flush, shaving edge slides'
        // 1px card ring. The 4px margin lets rings render just outside the
        // clip without bleeding into siblings. Mirror: CarouselLayout (React).
        swiperDiv.style.overflowX = "clip";
        swiperDiv.style.overflowY = "clip";
        swiperDiv.style.overflowClipMargin = "var(--dm-carousel-clip-margin, 4px)";

        var wrapperDiv = document.createElement("div");
        wrapperDiv.className = "swiper-wrapper";

        originalChildren.forEach(function (child) {
          var slide;
          if (child.classList && child.classList.contains("swiper-slide")) {
            slide = child;
          } else if (
            child.hasAttribute &&
            child.hasAttribute("data-slide-media-id")
          ) {
            // A product-media item SSR'd for the GROUP layout (this list is
            // `desktopLayout: group` + `mobileLayout: carousel`, or the other
            // way round). Promote it to a slide IN PLACE rather than wrapping
            // it: the sync listeners in dm-dropmagic.js read
            // `data-slide-media-id` / `data-slide-variant-id` off the
            // `.swiper-slide` element itself, and wrapping would bury those
            // ids one level down — variant sync would silently stop matching.
            child.classList.remove("dm-media-item");
            child.classList.add("swiper-slide");
            slide = child;
          } else {
            slide = document.createElement("div");
            slide.className = "swiper-slide";
            slide.appendChild(child);
          }
          wrapperDiv.appendChild(slide);
        });

        swiperDiv.appendChild(wrapperDiv);
        el.innerHTML = "";
        trackDiv.appendChild(swiperDiv);
        el.appendChild(trackDiv);

        if (!arrowGroup) {
          arrowGroup = document.createElement("div");
          arrowGroup.className = "dm-arrow-group";
          prevBtn = document.createElement("div");
          prevBtn.className = "swiper-button-prev";
          nextBtn = document.createElement("div");
          nextBtn.className = "swiper-button-next";
          arrowGroup.appendChild(prevBtn);
          arrowGroup.appendChild(nextBtn);
        }
        trackDiv.appendChild(arrowGroup);

        if (!pagEl) {
          pagEl = document.createElement("div");
          pagEl.className = "swiper-pagination";
        }
        // Independent dots: append as a direct child of the track (corner
        // positioning is CSS-driven off `data-dots-position`). Co-located
        // dots already live inside `arrowGroup` (appended just above), so
        // appending here would yank them back out and break the flex row.
        if (!isPagCoLocated) {
          trackDiv.appendChild(pagEl);
        }

        // Thumbnail strip — derived chrome: clone each slide's DOM into a
        // square thumb (never authored content — the strip can't diverge
        // from the carousel), append after the track, init as a plain
        // Swiper, and hand it to the main instance via the Thumbs module
        // below. Mirror: the strip render + init in carousel-layout.tsx.
        if (effThumbsShow) {
          thumbsStripDiv = document.createElement("div");
          thumbsStripDiv.className = "dm-thumbs";
          var thumbsSwiperDiv = document.createElement("div");
          thumbsSwiperDiv.className = "swiper";
          var thumbsWrapperDiv = document.createElement("div");
          thumbsWrapperDiv.className = "swiper-wrapper";
          for (var si = 0; si < wrapperDiv.children.length; si++) {
            var tSlide = document.createElement("div");
            tSlide.className = "swiper-slide";
            var clone = wrapperDiv.children[si].cloneNode(true);
            clone.classList.remove(
              "swiper-slide",
              "dm-media-item",
              "swiper-slide-active",
              "swiper-slide-next",
              "swiper-slide-prev",
            );
            clone.removeAttribute("data-swiper-slide-index");
            tSlide.appendChild(clone);
            thumbsWrapperDiv.appendChild(tSlide);
          }
          thumbsSwiperDiv.appendChild(thumbsWrapperDiv);
          thumbsStripDiv.appendChild(thumbsSwiperDiv);
          el.appendChild(thumbsStripDiv);
          try {
            thumbsSw = new Swiper(thumbsSwiperDiv, {
              direction: effThumbsPos === "under" ? "horizontal" : "vertical",
              slidesPerView: "auto",
              spaceBetween: 8,
              // Mirrors carousel-layout.tsx: the strip starts at the main
              // image's left edge, never centred (founder, 2026-10-20).
              centerInsufficientSlides: false,
              watchOverflow: true,
              watchSlidesProgress: true,
              slideToClickedSlide: false,
              observer: true,
              observeParents: true,
            });
            // Buy box 3 (2026-11-17): mark the strip's sides that hold more
            // thumbs (`data-dm-thumbs-more`: start / end) so dm-theme.css
            // fades that edge instead of cutting a thumb in half with no
            // cue. Mirrors carousel-layout.tsx.
            var markThumbEdges = function () {
              var more = thumbsSw.isLocked
                ? ""
                : [thumbsSw.isBeginning ? "" : "start", thumbsSw.isEnd ? "" : "end"]
                    .filter(Boolean)
                    .join(" ");
              // Write only on a change: the strip is the thumbs Swiper's
              // parent and `observeParents` re-runs `update()` (→ progress →
              // here) on ANY attribute write, same value included, a
              // microtask loop that froze the page once the strip overflowed.
              if (more === (thumbsStripDiv.getAttribute("data-dm-thumbs-more") || "")) return;
              if (more) thumbsStripDiv.setAttribute("data-dm-thumbs-more", more);
              else thumbsStripDiv.removeAttribute("data-dm-thumbs-more");
            };
            ["progress", "resize", "lock", "unlock"].forEach(function (ev) {
              thumbsSw.on(ev, markThumbEdges);
            });
            markThumbEdges();
          } catch (e2) {
            console.warn("[dm-list] thumbs Swiper init error:", e2);
          }
        }

        // Non-loop full-width → measured gutter (now that the `.swiper` is in
        // the DOM with the CSS bleed applied). Loop full-width → fixed leading
        // peek. Contained → no offset.
        var offsets = carouselOffsets(swiperDiv);

        try {
          sw = new Swiper(
            swiperDiv,
            Object.assign(
              {},
              effectConfig,
              // Link the derived strip (built above) — the Thumbs module owns
              // click-to-navigate, follow-on-change and the active class.
              thumbsSw ? { thumbs: { swiper: thumbsSw } } : {},
              {
              // Mobile-first: base = mobile, `breakpoints` switches to the
              // desktop count at 768px of VIEWPORT width — same threshold as
              // the CSS @media block and the layout flip above, so every
              // responsive knob (layout, direction, chrome, slide count) flips
              // together. NOT container-based: a carousel in a sub-768px
              // column (any 2-column section) must still show the desktop
              // count on desktop. Builder mirror: carousel-layout.tsx (picks
              // the effective count per canvas breakpoint in React).
              slidesPerView: effSlidesPerViewSm,
              spaceBetween: effSpaceBetween,
              speed: speed,
              slidesOffsetBefore: offsets.before,
              slidesOffsetAfter: offsets.after,
              grabCursor: true,
              loop: loop,
              rewind: rewind,
              // loop + centered needs clones on both flanks; pad the budget so
              // the centered active slide isn't left with a blank gap. Mirror:
              // carousel-layout.tsx.
              loopAdditionalSlides:
                loop && effCentered
                  ? Math.ceil(Math.max(effSlidesPerView, effSlidesPerViewSm))
                  : 0,
              centeredSlides: effCentered || swipeCenterOn,
              // The centred phone swipe starts and ends on the content edge
              // (dm-theme.css § E3); only its own cards are centred.
              // Mirror: carousel-layout.tsx.
              centeredSlidesBounds: swipeCenterOn,
              direction: effectiveDirection,
              breakpointsBase: "window",
              // The desktop entry only carries `centeredSlides` for a centred
              // swipe row (it has to switch it back off); every other list
              // keeps the entry it always had.
              breakpoints: {
                768: swipeCenterOn
                  ? { slidesPerView: effSlidesPerView, centeredSlides: effCentered, centeredSlidesBounds: false }
                  : { slidesPerView: effSlidesPerView },
              },
              // Swiper's default (true) silently swallows slideNext() while
              // `animating` is set, and `animating` only clears on the
              // wrapper's transitionend — one missed/cancelled transition
              // and the loop seam goes dead. Mirror: carousel-layout.tsx.
              loopPreventsSliding: false,
              slideToClickedSlide: true,
              navigation: { nextEl: nextBtn, prevEl: prevBtn },
              pagination: {
                el: pagEl,
                clickable: true,
                // Always bullets — variant shape (fluid pill, backdrop frost,
                // etc.) is CSS-driven via `[data-dots-style='…']`.
                type: "bullets",
              },
              autoplay: autoplay
                ? {
                    delay: autoplayDelay,
                    disableOnInteraction: false,
                    pauseOnMouseEnter: pauseOnHover,
                  }
                : false,
              preventInteractionOnTransition: false,
              watchOverflow: false,
              observer: true,
              observeParents: true,
            }),
          );
        } catch (e) {
          console.warn("[dm-list] Swiper init error:", e);
        }

        if (sw) {
          el.__dmSwiper = sw;
          // Nothing to scroll → no arrows / dots. Re-read on every re-measure.
          // Write only on a change: Swiper's `observeParents` watches this
          // host, so an unconditional write re-fires `observerUpdate` forever.
          var syncFits = function () {
            var v = carouselFits(sw) ? "true" : "false";
            if (el.getAttribute("data-carousel-fits") !== v) el.setAttribute("data-carousel-fits", v);
          };
          ["resize", "update", "breakpoint", "slidesLengthChange", "observerUpdate"].forEach(function (ev) {
            sw.on(ev, syncFits);
          });
          syncFits();
          var productId = el.dataset.dmProductId || null;
          // A product gallery (static slides, `bind: product.media`) announces
          // the shopper's slide too, flagged `gallery`: a slide that is one
          // variant's own photo selects that variant (dm-dropmagic.js
          // `selectVariantForMedia`, system 6). Mirror: carousel-layout.tsx.
          var syncSiblings = el.getAttribute("data-list-sync-siblings") === "true";
          var gallery = !syncSiblings && el.getAttribute("data-bind") === "product.media";
          if (productId && (syncSiblings || gallery)) {
            sw.on("slideChange", function () {
              if (sw.__dmProgrammatic) return;
              var idx = sw.realIndex;
              // Resolve by data-swiper-slide-index (the original index
              // Swiper stamps in loop mode) — v12 loopFix ROTATES the real
              // slide DOM (no `.swiper-slide-duplicate` clones since v9),
              // so a positional lookup emits the WRONG slide's ids after
              // the first wrap. Positional fallback covers non-loop (no
              // attribute, DOM never moves). Scoped to the MAIN .swiper —
              // the host may also hold the derived thumb strip, whose
              // slides duplicate these attrs. Mirror: carousel-layout.tsx.
              var scopeRoot = sw.el || el;
              var active = scopeRoot.querySelector(
                '.swiper-slide[data-swiper-slide-index="' + idx + '"]',
              );
              if (!active) {
                active = scopeRoot.querySelectorAll(".swiper-slide")[idx];
              }
              var vAttr = active
                ? active.getAttribute("data-slide-variant-id")
                : null;
              var firstV = vAttr ? vAttr.split(",")[0] : null;
              var mediaAttr = active
                ? active.getAttribute("data-slide-media-id")
                : null;
              if (window.dropmagic) {
                window.dropmagic.emit("dm:carousel-slide-changed", {
                  productId: productId,
                  slideIndex: idx,
                  variantId: firstV ? Number(firstV) : null,
                  mediaId: mediaAttr ? Number(mediaAttr) : null,
                  gallery: gallery,
                });
              }
            });
          }
        }
      }

      // Demote a product-media item back to a grid item — the mirror of
      // initCarousel's in-place promotion. `.swiper-slide` carries an unscoped
      // `width/height: 100%` from swiper-bundle.css, which would leak into the
      // CSS grid if left on. No-op for non-bound children.
      function demoteMediaItem(child) {
        if (
          child.classList &&
          child.hasAttribute &&
          child.hasAttribute("data-slide-media-id")
        ) {
          child.classList.remove("swiper-slide");
          child.classList.add("dm-media-item");
        }
      }

      function destroyCarousel() {
        // Claim group layout FIRST, before the `isCarousel` guard. A list can
        // want group on THIS viewport while having SSR'd as carousel
        // (`initial_layout` = desktop_layout, so a `desktop: carousel` +
        // `mobile: group` list lands on a phone marked carousel, with its media
        // items already `.swiper-slide`-classed) — Swiper was never inited, but
        // the attr and the classes still have to say group or the CSS grid
        // never takes and swiper-bundle's slide sizing leaks in.
        el.setAttribute("data-list-layout", "group");

        if (!isCarousel) {
          // Never inited: the DOM is still the flat SSR shape (Liquid emits the
          // slides as direct children — the `.swiper` track is built by
          // initCarousel), so only the classes need fixing.
          originalChildren.forEach(demoteMediaItem);
          return;
        }
        isCarousel = false;

        if (sw) {
          sw.destroy(true, true);
          sw = null;
        }
        el.removeAttribute("data-carousel-fits");
        // Strip teardown — we created the instance (not the Thumbs module),
        // so we destroy it; the DOM is runtime-built chrome, safe to drop.
        if (thumbsSw) {
          try {
            thumbsSw.destroy(true, true);
          } catch (e3) {
            /* already destroyed */
          }
          thumbsSw = null;
        }
        if (thumbsStripDiv && thumbsStripDiv.parentNode) {
          thumbsStripDiv.parentNode.removeChild(thumbsStripDiv);
        }
        thumbsStripDiv = null;
        delete el.__dmSwiper;

        // Restore: children flat, with chrome appended back as siblings
        // (so a subsequent re-init can pick them up via the same scoped
        // queries). Mirrors the SSR DOM shape from dm-list.liquid.
        el.innerHTML = "";
        originalChildren.forEach(function (child) {
          demoteMediaItem(child);
          el.appendChild(child);
        });
        if (arrowGroup) el.appendChild(arrowGroup);
        // Co-located pagination rides inside `arrowGroup` (re-appended above) —
        // appending it here would detach it back to a bare sibling and lose
        // the co-located shape on a subsequent re-init.
        if (pagEl && !isPagCoLocated) el.appendChild(pagEl);
      }

      // Per-instance check used by the shared window resize listener.
      el._dmCheckViewport = function () {
        var isMobile = window.innerWidth <= BREAKPOINT;
        var activeLayout = isMobile ? mobileLayout : desktopLayout;
        if (activeLayout === "carousel") {
          initCarousel();
          // Re-sync the full-width gutter offset on every resize — the host
          // caps at the section max-width, so the gutter can change even when
          // the carousel stays mounted. Mirror: the ResizeObserver in
          // carousel-layout.tsx.
          if ((useMeasuredOffsets || swipeOn) && sw && swiperEl) {
            var off = carouselOffsets(swiperEl);
            sw.params.slidesOffsetBefore = off.before;
            sw.params.slidesOffsetAfter = off.after;
            sw.update();
          }
        } else {
          destroyCarousel();
        }
      };

      // Expose destroy for cleanup on disconnect — closure-bound to
      // this instance's `sw` reference.
      el._dmDestroyCarousel = destroyCarousel;

      instances.push(el);
      el._dmCheckViewport();

      // Gallery zoom: re-mark after every layout pass (a carousel (re-)init
      // clones the slides into the thumb strip, marks included).
      if (el._dmZoom) {
        var checkViewport = el._dmCheckViewport;
        el._dmCheckViewport = function () {
          checkViewport();
          zoomMark(el);
          zoomButton(el);
        };
        zoomMark(el);
        zoomButton(el);
      }
    }

    disconnectedCallback() {
      zoomDetach(this);
      // Best-effort Swiper teardown + restore flat DOM, in case the
      // host element returns to the DOM later (rare; ResizeObserver in
      // editor preview can re-attach the same iframe).
      if (this._dmDestroyCarousel) {
        try {
          this._dmDestroyCarousel();
        } catch (e) {
          /* swallow — element is leaving anyway */
        }
      }
      var idx = instances.indexOf(this);
      if (idx !== -1) instances.splice(idx, 1);
    }
  }

  customElements.define("dm-list", DmList);

  // The builder's VIEW canvas renders a List as a plain element (React owns
  // its carousel), so no `<dm-list>` connects there and a click on a photo
  // opened nothing in /preview (G9). Attach the zoom to those hosts too,
  // and re-attach after React re-renders (the button is re-appended).
  // Never in the edit canvas (`zoomEnabled`); a storefront has no such host.
  function zoomScan() {
    if (document.documentElement.hasAttribute("data-dm-edit")) return;
    var hosts = document.querySelectorAll("[data-atom-type='list'][data-list-zoom='lightbox']");
    for (var i = 0; i < hosts.length; i++) {
      var h = hosts[i];
      if (h.tagName === "DM-LIST") continue;
      zoomAttach(h);
      zoomMark(h);
      zoomButton(h);
    }
  }
  var zoomScanQueued = false;
  function zoomScanSoon() {
    if (zoomScanQueued) return;
    zoomScanQueued = true;
    window.requestAnimationFrame(function () {
      zoomScanQueued = false;
      zoomScan();
    });
  }
  function zoomBoot() {
    zoomScanSoon();
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        if (records[i].target.closest && records[i].target.closest(".dm-zoom, .dm-zoom-stage-btn")) continue;
        zoomScanSoon();
        return;
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) zoomBoot();
  else document.addEventListener("DOMContentLoaded", zoomBoot);
})();

/* DearlyPaws zoom hint 2026-12-19: hover shows magnifier icon only;
   click opens dm lightbox to zoom (samba: no hover magnification). */
(function(){
  if(window.__dpZoomHintInit) return; window.__dpZoomHintInit=true;
  var badge=null;
  function build(){
    badge=document.createElement('div');
    badge.setAttribute('aria-hidden','true');
    badge.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#4A423B" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>';
    badge.style.cssText='position:fixed;width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.92);box-shadow:0 2px 10px rgba(0,0,0,.25);display:none;align-items:center;justify-content:center;pointer-events:none;z-index:9998;';
    document.body.appendChild(badge);
  }
  document.addEventListener('mousemove',function(e){
    var img=e.target.closest?e.target.closest('img[data-dm-zoomable]'):null;
    if(!img||img.closest('.dm-thumbs')){ if(badge)badge.style.display='none'; return; }
    var r=img.getBoundingClientRect();
    if(r.width<200){ if(badge)badge.style.display='none'; return; }
    if(!badge)build();
    img.style.cursor='zoom-in';
    badge.style.display='flex';
    badge.style.left=(r.right-52)+'px';
    badge.style.top=(r.top+12)+'px';
  },{passive:true});
  document.addEventListener('mousedown',function(){if(badge)badge.style.display='none';});
  document.addEventListener('mouseleave',function(){if(badge)badge.style.display='none';});
  /* Lightbox local zoom: click image to zoom in at that spot, move mouse
     to pan across details, click again to return to full image. */
  var zoomed=false, downPos=null;
  function lbImg(e){return e.target.closest?e.target.closest('.dm-zoom__img'):null;}
  function setOrigin(img,e){
    var stage=img.closest('.dm-zoom__stage')||img.parentElement;
    var r=(stage||img).getBoundingClientRect();
    var x=Math.min(100,Math.max(0,(e.clientX-r.left)/r.width*100));
    var y=Math.min(100,Math.max(0,(e.clientY-r.top)/r.height*100));
    img.style.transformOrigin=x+'% '+y+'%';
  }
  function resetZoom(img){
    zoomed=false;
    if(img){img.style.transform='';img.style.cursor='zoom-in';}
  }
  document.addEventListener('pointerdown',function(e){
    if(lbImg(e)) downPos={x:e.clientX,y:e.clientY};
  });
  document.addEventListener('click',function(e){
    var img=lbImg(e); if(!img)return;
    if(downPos && Math.hypot(e.clientX-downPos.x,e.clientY-downPos.y)>8){downPos=null;return;}
    downPos=null;
    img.style.transition='transform .25s ease';
    if(zoomed){ resetZoom(img); }
    else{
      setOrigin(img,e);
      img.style.transform='scale(2.5)';
      img.style.cursor='zoom-out';
      zoomed=true;
    }
  });
  document.addEventListener('mousemove',function(e){
    if(!zoomed)return;
    var img=document.querySelector('.dm-zoom__img');
    if(!img||!e.target.closest||!e.target.closest('.dm-zoom'))return;
    img.style.transition='none';
    setOrigin(img,e);
  },{passive:true});
  /* Reset when navigating to another image or closing */
  new MutationObserver(function(){
    var img=document.querySelector('.dm-zoom__img');
    if(img&&zoomed&&!img.getAttribute('src')) resetZoom(img);
  }).observe(document.body,{attributes:true,subtree:true,attributeFilter:['src']});
  document.addEventListener('click',function(e){
    if(e.target.closest&&e.target.closest('.dm-zoom__prev,.dm-zoom__next,.dm-zoom__close')){
      resetZoom(document.querySelector('.dm-zoom__img'));
    }
  },true);
})();
