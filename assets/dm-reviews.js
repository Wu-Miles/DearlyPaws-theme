/**
 * Dropmagic Reviews widget — single source of truth for both surfaces.
 *
 * - Storefront: loaded via `<script src>` in `sections/dm-head.liquid`.
 * - Editor canvas: re-exported as source text by
 *   `src/components/builder/canvas/runtime-scripts.ts` and injected into the
 *   iframe (edit + view modes).
 *
 * `<dm-reviews>` reads its reviews (`<dm-review-item>` children of
 * `[data-reviews-list]`) through their attributes — `data-review-rating`,
 * `data-review-photos`, `data-review-date` — and:
 *   - fills the summary: average, `--dm-reviews-avg` on the stars, the count
 *     line, each bar's `--dm-reviews-share` + count (same math as
 *     `summarizeReviews` in src/utils/builder/reviews.ts, which the publish
 *     transpiler bakes into the Liquid for first paint);
 *   - sorts (featured = authored order · most recent · highest rated ·
 *     lowest rated · with photos) the WHOLE list (every review is in the DOM;
 *     paging only hides), filters by star level (a distribution row; again or "Clear"
 *     resets; or the folded `[data-reviews-filter-select]`, same state) and
 *     pages ("Show more" adds one page); prints "N reviews" into
 *     `[data-reviews-total]` (the split layout's list header); with app
 *     numbers, the empty `[data-reviews-end]` hook is a running footer,
 *     "Showing 6 of 11,340 reviews" (`data-reviews-footer`; under a star
 *     filter, of that row's count; `data-reviews-ended` once paged out);
 *   - headline numbers (`data-reviews-source="app"`): the merchant's own
 *     review-app average + total (`data-reviews-app-average` / `-count`)
 *     and the breakdown from their typed shares (`-app-distribution`, 5★
 *     first; empty = the page's own shares) fill the summary, the bars and
 *     "N reviews", while sort / filter / paging still run on the reviews in
 *     the list (same math as `appReviewsSummary` in reviews.ts). Invalid
 *     numbers fall back to the page's reviews;
 *   - "Read more" (`data-reviews-clamp="N"`): CSS cuts each review text at N
 *     lines; the runtime marks the reviews whose text really overflows
 *     (`data-review-clamped`), labels their `[data-review-more]` hook and
 *     toggles `data-review-expanded` on a tap;
 *     A cut text shows a trimmed copy in the `.dm-review__excerpt` hook
 *     (`data-review-excerpt`): the cut moved back to a word end, trailing
 *     punctuation dropped, then "…" (the native clamp printed "day.…");
 *   - dates: each review's ISO `data-review-date` printed in the page
 *     locale (`Shopify.locale`, else `<html lang>`) into the empty
 *     `.dm-review__date` / `.dm-review__when` hooks ("Nov 12, 2026" in
 *     English, "12 nov. 2026" in French);
 *   - phones (≤ 768px) page at most 4 reviews at a time (`perPage` above 4
 *     is the desktop page);
 *   - masonry (`layout: masonry`, desktop): the cards are placed in a grid of
 *     1px rows, each spanning its own height (`--dm-review-span`, measured,
 *     kept current by a ResizeObserver), so every card goes to the shortest
 *     column and "Show more" never leaves one column far longer than the
 *     rest (CSS columns re-balanced the whole wall and left holes);
 *   - with the photo strip on (`data-reviews-media="true"`), fills
 *     `[data-reviews-media-strip]` with every review photo (a tap opens that
 *     review: filter cleared, paged in, scrolled to) and stamps
 *     `data-reviews-media-count` (CSS shows the row only above 0);
 *   - topic chips (`data-reviews-topics="Taste; Energy=energy|focus"`,
 *     D097): fills `[data-reviews-topic-bar]` with an "All" chip
 *     (`data-reviews-topics-all`) and one pill per topic whose words appear
 *     (at a word start) in a review's title or text; a tap filters the list
 *     to that topic, on top of the star filter. A topic no review mentions
 *     gets no chip. Counts print on the chips only while the summary counts
 *     the list itself (not under app numbers, where they would read small).
 *   - "Was this helpful?" (`[data-review-helpful]`, a review's `helpful`
 *     count): a tap toggles `aria-pressed`, a local vote with no server; CSS
 *     swaps the printed count for the count + 1 (both are in the markup).
 *
 * Carousel layout (`data-reviews-layout="carousel"`): every matching review is
 * in one row (no paging); the row is a CSS scroll-snap track (swipe on
 * phones) and the prev / next arrows scroll it by one card, disabled at the
 * ends. A scroll-snap track, not the List atom's Swiper carousel: this
 * runtime re-orders, filters and hides its children in place, and Swiper
 * wraps the children in its own wrapper + slide DOM and keeps its own slide
 * index, so the two would fight over the same nodes.
 *
 * React safety: in the editor / preview (`data-dm-edit` / `data-dm-preview` on
 * <html>) the list is React's, so order is CSS `order` and visibility is
 * `hidden`; the DOM is never moved. On the storefront the nodes are really
 * reordered, so keyboard and screen-reader order follow the visual order.
 * The runtime only ever writes into nodes the renderers leave empty, and a
 * MutationObserver re-runs it when a review or a widget setting changes.
 *
 * Plain ES2017, no transpilation. IIFE-wrapped. Idempotent.
 */
(function () {
  if (window.__dmReviewsInit) return;
  window.__dmReviewsInit = true;

  var STARS = [5, 4, 3, 2, 1];

  function simulated() {
    var root = document.documentElement;
    return root.hasAttribute('data-dm-edit') || root.hasAttribute('data-dm-preview');
  }

  function stars(value) {
    var n = Math.round(Number(value));
    if (!isFinite(n)) return 5;
    return Math.min(5, Math.max(1, n));
  }

  // Words come from the runtime strings table (dm-dropmagic.js `dm.t`, page
  // language); English if the hub isn't loaded.
  function str(key, vars, fallback) {
    var dm = window.dropmagic;
    return dm && dm.t ? dm.t(key, vars) : fallback;
  }

  // `shown` = how the number prints (a review-app total is grouped).
  function countLabel(n, shown) {
    var noun = n === 1 ? str('reviewOne', null, 'review') : str('reviewMany', null, 'reviews');
    var v = shown === undefined ? n : shown;
    return str('basedOn', { n: v, reviews: noun }, 'Based on ' + v + ' ' + noun);
  }

  function totalLabel(n, shown) {
    var noun = n === 1 ? str('reviewOne', null, 'review') : str('reviewMany', null, 'reviews');
    var v = shown === undefined ? n : shown;
    return str('reviewCount', { n: v, reviews: noun }, v + ' ' + noun);
  }

  // A count in the page language's grouping ("11,340", "11 340").
  function formatCount(n) {
    try {
      return n.toLocaleString(document.documentElement.lang || 'en');
    } catch (e) {
      return String(n);
    }
  }

  // "My review app's numbers" — twins of `parseAppRating`,
  // `parseRatingDistribution` and `splitReviewCount` (src/utils/builder/reviews.ts).
  function appNumbers(el) {
    if (el.getAttribute('data-reviews-source') !== 'app') return null;
    var a = Number(String(el.getAttribute('data-reviews-app-average') || '').trim().replace(',', '.'));
    var raw = String(el.getAttribute('data-reviews-app-count') || '').trim().replace(/[\s,.'\u2019_]/g, '');
    var c = raw === '' ? NaN : Number(raw);
    if (!isFinite(a) || a <= 0 || a > 5 || !isFinite(c) || c < 1 || Math.floor(c) !== c) return null;
    return { avg: Math.round(a * 10) / 10, count: c, shares: parseDistribution(el.getAttribute('data-reviews-app-distribution')) };
  }

  function parseDistribution(raw) {
    if (!raw || !String(raw).trim()) return null;
    var parts = String(raw).split(/[,;/\s]+/).filter(Boolean).map(function (p) { return Number(p.replace('%', '')); });
    if (parts.length !== 5) return null;
    for (var i = 0; i < 5; i++) if (!isFinite(parts[i]) || parts[i] < 0) return null;
    var sum = parts.reduce(function (x, y) { return x + y; }, 0);
    return sum > 0 ? parts.map(function (n) { return n / sum; }) : null;
  }

  function splitCount(total, shares) {
    var raw = shares.map(function (s) { return s * total; });
    var out = raw.map(Math.floor);
    var left = total - out.reduce(function (x, y) { return x + y; }, 0);
    var order = raw
      .map(function (r, i) { return { i: i, rem: r - Math.floor(r) }; })
      .sort(function (x, y) { return y.rem - x.rem || x.i - y.i; });
    for (var k = 0; left > 0 && k < order.length; k++, left--) out[order[k].i] += 1;
    return out;
  }

  // The page locale for dates: the storefront's Shopify locale, else the
  // frame's `<html lang>` (the editor sets it from the page language), else
  // English. Same pick as dm-delivery-date.js.
  function pageLocale() {
    var tag = (window.Shopify && window.Shopify.locale) || document.documentElement.getAttribute('lang') || 'en';
    try {
      return Intl.DateTimeFormat.supportedLocalesOf([tag]).length ? tag : 'en';
    } catch (e) {
      return 'en';
    }
  }

  var dateFormats = {};
  function formatDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return '';
    var loc = pageLocale();
    try {
      if (!dateFormats[loc]) dateFormats[loc] = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
      return dateFormats[loc].format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
    } catch (e) {
      return m[3].replace(/^0/, '') + '/' + m[2].replace(/^0/, '') + '/' + m[1];
    }
  }

  // The text a clamped body shows: up to the last WHOLE word that fits the
  // N lines, trailing punctuation dropped, then "…". Null = can't measure
  // (several text nodes), the native clamp stays.
  var TRAIL = /[\s.,;:!?\u2026\u00b7\-\u2013\u2014'"\u201c\u201d\u2018\u2019(\[]+$/;
  function excerptOf(body) {
    var node = body.firstChild;
    if (!node || node.nodeType !== 3 || node.nextSibling) return null;
    var text = node.nodeValue;
    var bottom = body.getBoundingClientRect().top + body.clientHeight + 1;
    var range = document.createRange();
    var fits = function (k) {
      range.setStart(node, 0);
      range.setEnd(node, k);
      var rects = range.getClientRects();
      return !rects.length || rects[rects.length - 1].bottom <= bottom;
    };
    var lo = 0;
    var hi = text.length;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (fits(mid)) lo = mid;
      else hi = mid - 1;
    }
    if (lo >= text.length) return null;
    // Room for the "…": end on the last whole word before the cut.
    var cut = text.slice(0, lo);
    if (!/\s/.test(text.charAt(lo))) cut = cut.replace(/\S*$/, '');
    cut = cut.replace(/\s+\S*$/, '').replace(TRAIL, '');
    return cut ? cut + '\u2026' : null;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function setAttr(el, name, on, value) {
    if (on) {
      var v = value === undefined ? '' : String(value);
      if (el.getAttribute(name) !== v) el.setAttribute(name, v);
    } else if (el.hasAttribute(name)) {
      el.removeAttribute(name);
    }
  }

  // Masonry columns (system 3 · B): which column each card (its height in
  // 1px rows, in visual order) goes to. `fixed[i]` (>= 0) keeps a card where
  // it already is: a "Show more" never moves a card already on screen. The
  // rest go to the shortest column, in order (the top of the wall keeps the
  // reading order); then the last free cards, up to MASONRY_TAIL, are
  // re-dealt over every column choice (each column still takes its cards in
  // order) for the lowest wall, then the most even bottom edge. The greedy
  // deal is kept unless a deal is strictly better.
  var MASONRY_TAIL = 6;
  function masonryColumns(spans, cols, fixed) {
    var n = spans.length;
    var col = [];
    var bottoms = [];
    var c;
    for (c = 0; c < cols; c++) bottoms.push(0);
    function shortest(b) {
      var m = 0;
      for (var k = 1; k < b.length; k++) if (b[k] < b[m]) m = k;
      return m;
    }
    var kept = 0;
    for (var i = 0; i < n; i++) {
      var f = fixed && fixed[i] >= 0 && fixed[i] < cols ? fixed[i] : -1;
      if (f >= 0 && kept === i) kept++;
      c = f >= 0 ? f : shortest(bottoms);
      col.push(c);
      bottoms[c] += spans[i];
    }
    var tail = cols > 1 ? Math.min(MASONRY_TAIL, n - kept, Math.max(0, n - cols)) : 0;
    if (!tail) return col;
    var head = n - tail;
    var base = [];
    for (c = 0; c < cols; c++) base.push(0);
    for (i = 0; i < head; i++) base[col[i]] += spans[i];
    function cost(b) {
      var max = Math.max.apply(null, b);
      return [max, max - Math.min.apply(null, b)];
    }
    function better(a, b) {
      return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
    }
    var best = col.slice(head);
    var bestCost = cost(bottoms);
    var pick = [];
    (function deal(k, b) {
      if (k === tail) {
        var cc = cost(b);
        if (better(cc, bestCost)) {
          bestCost = cc;
          best = pick.slice();
        }
        return;
      }
      for (var d = 0; d < cols; d++) {
        pick[k] = d;
        b[d] += spans[head + k];
        deal(k + 1, b);
        b[d] -= spans[head + k];
      }
    })(0, base);
    return col.slice(0, head).concat(best);
  }

  // "Taste; Energy=energy|focus" → [{ label, words: [RegExp] }]. Split on
  // ";" (or "," when there is none), each topic "label" or "label=w1|w2".
  function parseTopics(raw) {
    var text = String(raw || '').trim();
    if (!text) return [];
    var parts = text.split(text.indexOf(';') >= 0 || text.indexOf('\n') >= 0 ? /[;\n]/ : /,/);
    var out = [];
    parts.forEach(function (part) {
      var eq = part.indexOf('=');
      var label = (eq >= 0 ? part.slice(0, eq) : part).trim();
      if (!label) return;
      var words = (eq >= 0 ? part.slice(eq + 1) : label).split('|').map(function (w) { return w.trim().toLowerCase(); }).filter(Boolean);
      if (!words.length) words = [label.toLowerCase()];
      var res = words.map(function (w) {
        var esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        try {
          return new RegExp('(^|[^\\p{L}\\p{N}])' + esc, 'iu');
        } catch (e) {
          return new RegExp('(^|\\W)' + esc, 'i');
        }
      });
      out.push({ label: label, words: res });
    });
    return out;
  }

  function reviewText(el) {
    var t = el.querySelector('.dm-review__title');
    var b = el.querySelector('.dm-review__body');
    return ((t ? t.textContent : '') + ' ' + (b ? b.textContent : '')).replace(/\s+/g, ' ');
  }

  class DmReviews extends HTMLElement {
    connectedCallback() {
      this._filter = null;
      this._topic = null;
      this._sort = this.getAttribute('data-reviews-sort') || 'featured';
      this._visible = this._perPage();
      if (!this._wired) {
        this._wired = true;
        this.addEventListener('click', this._onClick.bind(this));
        this.addEventListener('change', this._onChange.bind(this));
      }
      this._onScroll = this._syncArrows.bind(this);
      this._onSize = this._onResize.bind(this);
      this._onCards = this._layoutMasonry.bind(this);
      // Phones page 4 at a time: a breakpoint change starts a fresh page.
      if (window.matchMedia && !this._phone) {
        var me = this;
        this._phone = window.matchMedia('(max-width: 768px)');
        this._onPhone = function () {
          me._visible = me._perPage();
          me._refresh();
        };
        if (this._phone.addEventListener) this._phone.addEventListener('change', this._onPhone);
        else if (this._phone.addListener) this._phone.addListener(this._onPhone);
      }
      this._visible = this._perPage();
      var self = this;
      // One microtask: the renderer (React in the editor, Liquid + block
      // render on the storefront) has put the reviews in by then.
      queueMicrotask(function () {
        self._refresh();
        self._observe();
        self._wireTrack();
        // Web fonts change line heights: re-measure the "Read more" cuts.
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { self._measureClamp(); });
        // A face can load LATER: a card "Show more" reveals may be the first
        // text to need a face or a unicode-range file (accents), so its
        // excerpt was cut under the fallback metrics and the clamp then cut
        // the excerpt itself ("birthday.…", S3-14). Re-measure on every load.
        if (document.fonts && document.fonts.addEventListener && !self._onFonts) {
          self._onFonts = function () { self._measureClamp(); };
          document.fonts.addEventListener('loadingdone', self._onFonts);
        }
      });
    }

    disconnectedCallback() {
      if (this._observer) this._observer.disconnect();
      this._observer = null;
      if (this._onFonts && document.fonts && document.fonts.removeEventListener) document.fonts.removeEventListener('loadingdone', this._onFonts);
      this._onFonts = null;
      if (this._track) this._track.removeEventListener('scroll', this._onScroll);
      if (this._resize) this._resize.disconnect();
      if (this._cards) this._cards.disconnect();
      if (this._phone) {
        if (this._phone.removeEventListener) this._phone.removeEventListener('change', this._onPhone);
        else if (this._phone.removeListener) this._phone.removeListener(this._onPhone);
      }
      this._track = null;
      this._resize = null;
      this._cards = null;
      this._phone = null;
    }

    _carousel() {
      return this.getAttribute('data-reviews-layout') === 'carousel';
    }

    // The carousel's row: arrows follow its scroll position and size.
    _wireTrack() {
      var list = this._list();
      if (!list || this._track === list) return;
      if (this._track) this._track.removeEventListener('scroll', this._onScroll);
      this._track = list;
      list.addEventListener('scroll', this._onScroll, { passive: true });
      if (window.ResizeObserver) {
        if (this._resize) this._resize.disconnect();
        this._resize = new ResizeObserver(this._onSize);
        this._resize.observe(list);
      }
      this._syncArrows();
    }

    _onResize() {
      this._syncArrows();
      this._measureClamp();
      this._layoutMasonry();
    }

    // Masonry (see the header): each shown card spans its height in 1px rows
    // (+ the row gap), so grid auto-placement drops it into the shortest
    // column. Desktop columns only; phones stack one column.
    _layoutMasonry() {
      var list = this._list();
      var on = !!list && this.getAttribute('data-reviews-layout') === 'masonry' && !!window.ResizeObserver;
      setAttr(this, 'data-reviews-masonry', on, 'grid');
      var items = this._items();
      if (!on) {
        items.forEach(function (el) {
          el.style.removeProperty('--dm-review-span');
          el.style.removeProperty('--dm-review-col');
          el.style.removeProperty('--dm-review-row');
        });
        if (this._cards) this._cards.disconnect();
        this._cards = null;
        return;
      }
      var cs = getComputedStyle(list);
      var gap = parseFloat(cs.columnGap) || 0;
      var cols = cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none' ? cs.gridTemplateColumns.trim().split(/\s+/).length : 1;
      if (!this._cards) this._cards = new ResizeObserver(this._onCards);
      var cards = this._cards;
      var shown = [];
      items.forEach(function (el, i) {
        if (el.hidden) {
          el.__dmMas = null;
          el.style.removeProperty('--dm-review-col');
          el.style.removeProperty('--dm-review-row');
          return;
        }
        var span = Math.ceil(el.getBoundingClientRect().height + gap);
        if (el.style.getPropertyValue('--dm-review-span') !== String(span)) el.style.setProperty('--dm-review-span', String(span));
        if (el.__dmSpanObs !== cards) {
          el.__dmSpanObs = cards;
          cards.observe(el);
        }
        // Placement order = the visual order: CSS `order` in the builder
        // (the DOM stays React's), DOM order on the storefront.
        shown.push({ el: el, span: span, key: parseInt(el.style.order, 10) || 0, i: i });
      });
      shown.sort(function (a, b) { return a.key - b.key || a.i - b.i; });
      // Placed explicitly (system 3 · B): grid auto-placement alone is the
      // greedy shortest-column rule, which with a few tall photo cards ends
      // one column ~500px short of the others (Curvd: 4 photo cards and 2
      // text cards over 3 columns).
      // The cards already placed at the same spot with the same height keep
      // their column (a contiguous run from the top; a filter / sort / a
      // photo that loads re-deals from that card on).
      var keep = true;
      var fixed = shown.map(function (s, k) {
        var m = s.el.__dmMas;
        keep = keep && !!m && m.cols === cols && m.k === k && m.span === s.span;
        return keep ? m.col : -1;
      });
      var col = masonryColumns(shown.map(function (s) { return s.span; }), cols, fixed);
      var tops = [];
      for (var c = 0; c < cols; c++) tops.push(0);
      shown.forEach(function (s, k) {
        var c = col[k];
        s.el.__dmMas = { col: c, cols: cols, k: k, span: s.span };
        var colV = String(c + 1);
        var rowV = String(tops[c] + 1);
        if (s.el.style.getPropertyValue('--dm-review-col') !== colV) s.el.style.setProperty('--dm-review-col', colV);
        if (s.el.style.getPropertyValue('--dm-review-row') !== rowV) s.el.style.setProperty('--dm-review-row', rowV);
        tops[c] += s.span;
      });
    }

    // "Read more": which shown reviews have a text the clamp actually cuts.
    // Measured with the clamp ON (an expanded review keeps its state).
    _measureClamp() {
      var on = !!this.getAttribute('data-reviews-clamp');
      var more = str('readMore', null, 'Read more');
      var less = str('readLess', null, 'Show less');
      this._items().forEach(function (el) {
        var body = el.querySelector('.dm-review__body');
        var btn = el.querySelector('[data-review-more]');
        if (!body || !btn) return;
        var open = el.hasAttribute('data-review-expanded');
        var excerpt = el.querySelector('.dm-review__excerpt');
        if (!on) {
          setAttr(el, 'data-review-clamped', false);
          setAttr(el, 'data-review-excerpt', false);
          if (open) el.removeAttribute('data-review-expanded');
          return;
        }
        if (!open && !el.hidden) {
          // Measure the real body under the clamp (the excerpt hides it).
          setAttr(el, 'data-review-excerpt', false);
          var cut = body.scrollHeight > body.clientHeight + 1;
          setAttr(el, 'data-review-clamped', cut);
          var short = cut && excerpt ? excerptOf(body) : null;
          if (short) setText(excerpt, short);
          setAttr(el, 'data-review-excerpt', !!short);
        }
        setText(btn, open ? less : more);
        setAttr(btn, 'aria-expanded', true, open ? 'true' : 'false');
      });
    }

    _syncArrows() {
      var list = this._list();
      var prev = this.querySelector('[data-reviews-prev]');
      var next = this.querySelector('[data-reviews-next]');
      if (!list || !prev || !next) return;
      var on = this._carousel();
      var max = list.scrollWidth - list.clientWidth;
      var atStart = !on || list.scrollLeft <= 1;
      var atEnd = !on || list.scrollLeft >= max - 1;
      if (prev.disabled !== atStart) prev.disabled = atStart;
      if (next.disabled !== atEnd) next.disabled = atEnd;
      setAttr(this, 'data-reviews-scrollable', on && max > 1);
      setAttr(prev, 'aria-label', true, str('previousReviews', null, 'Previous reviews'));
      setAttr(next, 'aria-label', true, str('nextReviews', null, 'Next reviews'));
    }

    // One card (+ the gap) per press, the shown cards only.
    _step(dir) {
      var list = this._list();
      if (!list) return;
      var card = this._items().filter(function (el) { return !el.hidden; })[0];
      var gap = parseFloat(getComputedStyle(list).columnGap) || 0;
      var step = card ? card.getBoundingClientRect().width + gap : list.clientWidth;
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      list.scrollBy({ left: dir * step, behavior: reduce ? 'auto' : 'smooth' });
    }

    _perPage() {
      var n = parseInt(this.getAttribute('data-reviews-per-page') || '6', 10);
      if (!(n > 0)) n = 6;
      // A phone screen holds about one card: 4 a page, not the desktop 6.
      return this._phone && this._phone.matches ? Math.min(n, 4) : n;
    }

    _list() {
      return this.querySelector('[data-reviews-list]');
    }

    _items() {
      var list = this._list();
      if (!list) return [];
      return Array.prototype.filter.call(list.children, function (el) {
        return el.tagName.toLowerCase() === 'dm-review-item';
      });
    }

    _observe() {
      var self = this;
      if (this._observer) this._observer.disconnect();
      this._observer = new MutationObserver(function (records) {
        var reset = false;
        for (var i = 0; i < records.length; i++) {
          var r = records[i];
          if (r.target === self && r.attributeName === 'data-reviews-sort') {
            self._sort = self.getAttribute('data-reviews-sort') || 'featured';
            reset = true;
          }
          if (r.target === self && (r.attributeName === 'data-reviews-per-page' || r.attributeName === 'data-reviews-layout')) reset = true;
        }
        if (reset) self._visible = self._perPage();
        self._refresh();
      });
      this._observer.observe(this, {
        subtree: true,
        attributes: true,
        attributeFilter: [
          'data-reviews-sort',
          'data-reviews-per-page',
          'data-reviews-layout',
          'data-reviews-photos',
          'data-reviews-media',
          'data-review-rating',
          'data-review-photos',
          'data-review-date',
          'data-review-recommends',
          'data-reviews-source',
          'data-reviews-app-average',
          'data-reviews-app-count',
          'data-reviews-app-distribution',
          'data-reviews-clamp',
          'data-reviews-topics',
          'data-reviews-topics-all',
        ],
      });
      var list = this._list();
      if (list) this._observer.observe(list, { childList: true });
    }

    _onClick(e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var toggle = t.closest('[data-review-more]');
      if (toggle && this.contains(toggle)) {
        var item = toggle.closest('dm-review-item');
        if (item) {
          setAttr(item, 'data-review-expanded', !item.hasAttribute('data-review-expanded'));
          this._measureClamp();
        }
        return;
      }
      // "Was this helpful?": a local vote, no server. Pressed = the shopper's
      // +1 (CSS shows the count + 1); a second tap takes it back.
      var vote = t.closest('[data-review-helpful]');
      if (vote && this.contains(vote)) {
        vote.setAttribute('aria-pressed', vote.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        return;
      }
      var row = t.closest('[data-reviews-filter]');
      if (row && this.contains(row)) {
        if (this.getAttribute('data-reviews-toolbar') === 'false') return;
        var s = parseInt(row.getAttribute('data-reviews-filter'), 10);
        this._filter = this._filter === s ? null : s;
        this._visible = this._perPage();
        this._refresh();
        return;
      }
      var topicChip = t.closest('.dm-reviews__topic[data-reviews-topic]');
      if (topicChip && this.contains(topicChip)) {
        var k = topicChip.getAttribute('data-reviews-topic');
        this._topic = k === '' ? null : parseInt(k, 10);
        this._visible = this._perPage();
        this._refresh();
        return;
      }
      if (t.closest('[data-reviews-clear]')) {
        this._filter = null;
        this._visible = this._perPage();
        this._refresh();
        return;
      }
      var shot = t.closest('[data-reviews-media-index]');
      if (shot && this.contains(shot)) {
        this._openReview(parseInt(shot.getAttribute('data-reviews-media-index'), 10));
        return;
      }
      if (t.closest('[data-reviews-prev]')) {
        this._step(-1);
        return;
      }
      if (t.closest('[data-reviews-next]')) {
        this._step(1);
        return;
      }
      // The `more` slot's Button (an `<a href="#">` on Shopify): page, and
      // cancel the jump to the top of the page.
      if (t.closest('[data-reviews-more] [data-atom-type="button"]')) {
        e.preventDefault();
        this._visible += this._perPage();
        this._refresh();
      }
    }

    // Show the review a strip photo came from: clear the star filter, page
    // until it is in, then bring it into view.
    _openReview(index) {
      var el = (this._mediaEls || [])[index];
      if (!el || !this.contains(el)) return;
      this._filter = null;
      this._topic = null;
      var total = this._items().length;
      this._refresh();
      while (el.hidden && this._visible < total) {
        this._visible += this._perPage();
        this._refresh();
      }
      if (!el.hidden && el.scrollIntoView) {
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      }
    }

    // The photo strip: the reviews' own photos, in authored order. Rebuilt
    // only when the set changes (the hook is empty in both renderers).
    _fillMedia(items, photosOn) {
      var strip = this.querySelector('[data-reviews-media-strip]');
      if (!strip) return;
      // The storefront really reorders the list on sort, so the strip keys
      // each review by the order it was first seen in (authored order), not
      // by its current position.
      var seq = this._mediaSeq || 0;
      items.forEach(function (it) {
        if (it.el.__dmAuthored === undefined) it.el.__dmAuthored = seq++;
      });
      this._mediaSeq = seq;
      var shots = [];
      if (photosOn && this.getAttribute('data-reviews-media') === 'true') {
        items
          .slice()
          .sort(function (a, b) { return a.el.__dmAuthored - b.el.__dmAuthored; })
          .forEach(function (it) {
            Array.prototype.forEach.call(it.el.querySelectorAll('.dm-review__photo'), function (img) {
              var src = img.getAttribute('src');
              if (src && shots.length < 24) shots.push({ src: src, el: it.el });
            });
          });
      }
      this._mediaEls = shots.map(function (s) { return s.el; });
      var sig = shots.map(function (s) { return s.el.__dmAuthored + '|' + s.src; }).join('\n');
      if (strip.__dmMediaSig !== sig) {
        strip.__dmMediaSig = sig;
        while (strip.firstChild) strip.removeChild(strip.firstChild);
        var label = str('photoFromReview', null, 'Photo from the review');
        shots.forEach(function (s, k) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'dm-reviews__media-item';
          b.setAttribute('data-reviews-media-index', String(k));
          b.setAttribute('aria-label', label);
          var img = document.createElement('img');
          img.src = s.src;
          img.alt = '';
          img.loading = 'lazy';
          b.appendChild(img);
          strip.appendChild(b);
        });
      }
      setAttr(this, 'data-reviews-media-count', true, shots.length);
    }

    // Each review's date in the page locale, into the empty date hooks
    // (Liquid bakes a first-paint copy the runtime replaces).
    _fillDates(items) {
      items.forEach(function (it) {
        var text = formatDate(it.date);
        Array.prototype.forEach.call(it.el.querySelectorAll('.dm-review__date, .dm-review__when'), function (n) {
          setText(n, text);
        });
      });
    }

    // The share line, the number set bold ("99% would recommend this
    // product"). Rebuilt only when the share changes (the hook is empty in both
    // renderers; Liquid bakes the same markup for first paint).
    _fillRecommend(pct) {
      var line = this.querySelector('[data-reviews-recommend-line]');
      if (!line) return;
      var sig = pct === null ? '' : String(pct);
      if (line.__dmRecSig === sig) return;
      line.__dmRecSig = sig;
      while (line.firstChild) line.removeChild(line.firstChild);
      if (pct === null) return;
      var parts = str('wouldRecommend', { n: '\u00a7' }, '\u00a7% would recommend this product').split('\u00a7');
      var after = parts[1] || '';
      var unit = '';
      if (after.slice(0, 2) === ' %') unit = ' %';
      else if (after.charAt(0) === '%') unit = '%';
      after = after.slice(unit.length);
      var strong = document.createElement('strong');
      strong.textContent = pct + unit;
      if (parts[0]) line.appendChild(document.createTextNode(parts[0]));
      line.appendChild(strong);
      if (after) line.appendChild(document.createTextNode(after));
    }

    // The chip row: rebuilt only when the topics or their labels change, so a
    // chip keeps its focus across a tap; state is `aria-pressed` + `hidden`.
    _fillTopics(topics, counts, active, showCounts) {
      var bar = this.querySelector('[data-reviews-topic-bar]');
      if (!bar) return;
      var allLabel = this.getAttribute('data-reviews-topics-all') || 'All';
      var sig = topics.length ? allLabel + '\n' + topics.map(function (tp) { return tp.label; }).join('\n') : '';
      if (bar.__dmTopicSig !== sig) {
        bar.__dmTopicSig = sig;
        while (bar.firstChild) bar.removeChild(bar.firstChild);
        if (sig) {
          var make = function (key, label) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'dm-reviews__topic';
            b.setAttribute('data-reviews-topic', key);
            b.setAttribute('aria-pressed', 'false');
            b.setAttribute('data-text-type', 'content');
            b.setAttribute('data-text-tag', 'span');
            b.setAttribute('data-text-size', 'content-sm');
            b.setAttribute('data-text-weight', 'medium');
            var l = document.createElement('span');
            l.textContent = label;
            b.appendChild(l);
            var c = document.createElement('span');
            c.className = 'dm-reviews__topic-count';
            b.appendChild(c);
            bar.appendChild(b);
          };
          make('', allLabel);
          topics.forEach(function (tp, k) { make(String(k), tp.label); });
        }
      }
      var visible = 0;
      Array.prototype.forEach.call(bar.querySelectorAll('[data-reviews-topic]'), function (chip) {
        var key = chip.getAttribute('data-reviews-topic');
        var k = key === '' ? null : parseInt(key, 10);
        var n = k === null ? null : counts[k] || 0;
        var hide = k !== null && n === 0;
        if (chip.hidden !== hide) chip.hidden = hide;
        if (!hide && k !== null) visible++;
        setAttr(chip, 'aria-pressed', true, active === k ? 'true' : 'false');
        setText(chip.querySelector('.dm-reviews__topic-count'), showCounts && k !== null ? String(n) : '');
      });
      setAttr(this, 'data-reviews-topics-shown', visible > 0);
    }

    _onChange(e) {
      var t = e.target;
      if (t && t.matches && t.matches('[data-reviews-sort-select]')) {
        this._sort = t.value;
        this._refresh();
      } else if (t && t.matches && t.matches('[data-reviews-filter-select]')) {
        // The folded star filter (split layout / no breakdown): the same
        // state the distribution rows toggle.
        var s = parseInt(t.value, 10);
        this._filter = s >= 1 && s <= 5 ? s : null;
        this._visible = this._perPage();
        this._refresh();
      }
    }

    _refresh() {
      var list = this._list();
      if (!list) return;
      var reactSafe = simulated();
      var photosOn = this.getAttribute('data-reviews-photos') !== 'false';
      var items = this._items().map(function (el, i) {
        return {
          el: el,
          i: i,
          rating: stars(el.getAttribute('data-review-rating')),
          photos: parseInt(el.getAttribute('data-review-photos') || '0', 10) || 0,
          date: el.getAttribute('data-review-date') || '',
        };
      });

      // ── summary ──
      var dist = STARS.map(function (s) {
        return items.filter(function (it) { return it.rating === s; }).length;
      });
      var total = items.reduce(function (a, it) { return a + it.rating; }, 0);
      var count = items.length;
      var avg = count ? Math.round((total / count) * 10) / 10 : 0;
      // The headline: the page's reviews, or the merchant's review-app
      // numbers (`source: app`). `count` / `dist` stay the LIST's (empty
      // state, paging, which bars can filter).
      var app = appNumbers(this);
      var headAvg = avg;
      var headCount = count;
      var headDist = dist;
      if (app) {
        var shares = app.shares || (count ? dist.map(function (n) { return n / count; }) : null);
        headAvg = app.avg;
        headCount = app.count;
        headDist = shares ? splitCount(app.count, shares) : [0, 0, 0, 0, 0];
      }
      setAttr(this, 'data-reviews-count', true, count);
      setAttr(this, 'data-reviews-headline', !!app, 'app');
      setText(this.querySelector('[data-reviews-average]'), headAvg.toFixed(1));
      setText(this.querySelector('[data-reviews-count]'), countLabel(headCount, app ? formatCount(headCount) : undefined));
      setText(this.querySelector('[data-reviews-total]'), totalLabel(headCount, app ? formatCount(headCount) : undefined));
      var starsEl = this.querySelector('[data-reviews-stars]');
      if (starsEl) starsEl.style.setProperty('--dm-reviews-avg', String(Math.round(headAvg * 2) / 2));
      if (this._filter !== null && !dist[STARS.indexOf(this._filter)]) this._filter = null;
      var filter = this._filter;
      var rows = this.querySelectorAll('[data-reviews-filter]');
      Array.prototype.forEach.call(rows, function (row) {
        var s = parseInt(row.getAttribute('data-reviews-filter'), 10);
        var n = headDist[STARS.indexOf(s)] || 0;
        row.style.setProperty('--dm-reviews-share', headCount ? String(Math.round((n / headCount) * 1000) / 1000) : '0');
        setText(row.querySelector('[data-reviews-dist-count]'), app ? formatCount(n) : String(n));
        // A bar filters the LIST: off when no listed review has that rating.
        row.disabled = (dist[STARS.indexOf(s)] || 0) === 0;
        setAttr(row, 'aria-pressed', true, filter === s ? 'true' : 'false');
      });
      var filterSelect = this.querySelector('[data-reviews-filter-select]');
      if (filterSelect) {
        Array.prototype.forEach.call(filterSelect.options, function (opt) {
          var s = parseInt(opt.value, 10);
          if (s >= 1 && s <= 5) opt.disabled = !dist[STARS.indexOf(s)];
        });
        var want = filter === null ? 'all' : String(filter);
        if (filterSelect.value !== want) filterSelect.value = want;
      }

      // ── topic chips: which reviews each topic covers ──
      var topics = parseTopics(this.getAttribute('data-reviews-topics'));
      var topicHits = topics.map(function (tp) {
        return items.map(function (it) {
          if (it.text === undefined) it.text = reviewText(it.el);
          return tp.words.some(function (re) { return re.test(it.text); });
        });
      });
      var topicCounts = topicHits.map(function (hits) { return hits.filter(Boolean).length; });
      if (this._topic !== null && !(topicCounts[this._topic] > 0)) this._topic = null;
      var topic = this._topic;
      this._fillTopics(topics, topicCounts, topic, !app);
      setAttr(this, 'data-reviews-topic-active', topic !== null, String(topic));

      this._fillMedia(items, photosOn);

      // ── "N% would recommend" — the reviews' own answers only ──
      var yes = 0;
      var no = 0;
      items.forEach(function (it) {
        var r = it.el.getAttribute('data-review-recommends');
        if (r === 'yes') yes++;
        else if (r === 'no') no++;
      });
      setAttr(this, 'data-reviews-recommend-count', true, yes + no);
      this._fillRecommend(yes + no ? Math.round((yes / (yes + no)) * 100) : null);

      // ── sort options that would lie are withdrawn ──
      var hasDates = items.some(function (it) { return it.date !== ''; });
      var select = this.querySelector('[data-reviews-sort-select]');
      if (select) {
        Array.prototype.forEach.call(select.options, function (opt) {
          var off = (opt.value === 'recent' && !hasDates) || (opt.value === 'photos' && !photosOn);
          opt.hidden = off;
          opt.disabled = off;
        });
      }
      var sort = this._sort;
      if ((sort === 'recent' && !hasDates) || (sort === 'photos' && !photosOn)) sort = 'featured';
      if (select && select.value !== sort) select.value = sort;

      // ── order, filter, page ──
      var sorted = items.slice().sort(function (a, b) {
        var d = 0;
        if (sort === 'recent') d = a.date === b.date ? 0 : a.date === '' ? 1 : b.date === '' ? -1 : a.date < b.date ? 1 : -1;
        else if (sort === 'highest') d = b.rating - a.rating;
        else if (sort === 'lowest') d = a.rating - b.rating;
        else if (sort === 'photos') d = (b.photos > 0 ? 1 : 0) - (a.photos > 0 ? 1 : 0);
        return d || a.i - b.i;
      });
      var shown = 0;
      var matching = 0;
      // The carousel has no pages: every matching review is in the row.
      var carousel = this._carousel();
      var visible = carousel ? Infinity : this._visible;
      sorted.forEach(function (it, k) {
        var match = (filter === null || it.rating === filter) && (topic === null || topicHits[topic][it.i]);
        if (match) matching++;
        var show = match && shown < visible;
        if (show) shown++;
        if (it.el.hidden !== !show) it.el.hidden = !show;
        if (reactSafe) {
          if (it.el.style.order !== String(k)) it.el.style.order = String(k);
        } else {
          list.appendChild(it.el);
        }
      });
      var hasMore = !carousel && matching > shown;
      setAttr(this, 'data-reviews-has-more', hasMore);
      setAttr(this, 'data-reviews-filtered', filter !== null);
      // With the review app's numbers above (`source: app`), the list is a
      // sample of them: the filter label drops the list's own count (it
      // would read "(3)" right under "991"), and once the list runs out
      // before the app total, the end line says how much of it is shown.
      setText(
        this.querySelector('[data-reviews-filter-label]'),
        filter === null
          ? ''
          : app
            ? str('filterShowingStar', { star: filter }, 'Showing ' + filter + '-star reviews')
            : str('filterShowing', { star: filter, n: matching }, 'Showing ' + filter + '-star reviews (' + matching + ')'),
      );
      // System 7: with app numbers the footer is a running count from the
      // first page ("Showing 6 of 11,340 reviews", then 12, 18, … as the
      // shopper pages through the pool); under a star filter M is that row's
      // printed count ("Showing 3 of 129 reviews"). Never "N of M" with M < N.
      var endText = '';
      if (app && !carousel && shown > 0) {
        // Under a topic chip the app has no per-topic total: M is the list's own.
        var of = topic !== null ? matching : filter === null ? app.count : Math.max(headDist[STARS.indexOf(filter)] || 0, matching);
        var endNoun = of === 1 ? str('reviewOne', null, 'review') : str('reviewMany', null, 'reviews');
        endText = str(
          'reviewsShownOf',
          { shown: formatCount(shown), n: formatCount(of), reviews: endNoun },
          'Showing ' + formatCount(shown) + ' of ' + formatCount(of) + ' ' + endNoun,
        );
      }
      setText(this.querySelector('[data-reviews-end]'), endText);
      setAttr(this, 'data-reviews-footer', endText !== '');
      setAttr(this, 'data-reviews-ended', endText !== '' && !hasMore);
      setAttr(this, 'data-reviews-ready', true);
      // A new filter / sort starts the row from its first card.
      var sig = carousel ? filter + '|' + topic + '|' + sort : '';
      if (carousel && this._trackSig !== undefined && this._trackSig !== sig && list.scrollLeft) list.scrollLeft = 0;
      this._trackSig = sig;
      this._fillDates(items);
      this._syncArrows();
      this._measureClamp();
      this._layoutMasonry();
      // Our own writes (a storefront reorder) must not re-trigger us.
      if (this._observer) this._observer.takeRecords();
    }
  }

  if (!customElements.get('dm-reviews')) customElements.define('dm-reviews', DmReviews);
})();
