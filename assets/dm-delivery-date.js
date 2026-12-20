/**
 * dm-delivery-date.js — vanilla delivery-date init for Shopify.
 * Mirror of `src/components/builder/blocks/atoms/delivery-date/runtime.ts`.
 * Keep both in sync when the algorithm changes (different runtimes:
 * Vite-bundled iframe vs plain <script>, so the source can't be literally
 * shared without a build step).
 *
 * Computes `delivery.now / .dispatched / .delivered` once on mount from
 * day-offset attributes and writes them into [data-bind="delivery.X"]
 * descendants. No interval — dates only depend on the visit day.
 */
(function () {
  var LOCALE_MAP = {
    en: "en-US", es: "es-ES", fr: "fr-FR", pt: "pt-PT", de: "de-DE",
    it: "it-IT", nl: "nl-NL", pl: "pl-PL", ro: "ro-RO", el: "el-GR",
    cs: "cs-CZ", hu: "hu-HU", sv: "sv-SE", da: "da-DK", fi: "fi-FI",
    no: "no-NO", sk: "sk-SK", bg: "bg-BG", tr: "tr-TR", id: "id-ID",
    vi: "vi-VN", sr: "sr-RS", hr: "hr-HR", bs: "bs-BA", sl: "sl-SI",
    lt: "lt-LT", lv: "lv-LV", et: "et-EE", uk: "uk-UA", mk: "mk-MK",
    is: "is-IS", ru: "ru-RU", mt: "mt-MT"
  };

  // The storefront's Shopify locale, else the page's <html lang> (the canvas
  // previews set it from the page language); first subtag.
  function pickLocale() {
    var tag = (window.Shopify && window.Shopify.locale) || document.documentElement.getAttribute("lang") || "en";
    var code = String(tag).toLowerCase().split(/[-_]/)[0];
    return LOCALE_MAP[code] || "en-US";
  }

  function formatOptions(format) {
    if (format === "long") return { weekday: "short", month: "short", day: "numeric" };
    if (format === "medium") return { day: "numeric", month: "short", year: "numeric" };
    return { day: "numeric", month: "short" };
  }

  function addDays(d, days) {
    var next = new Date(d);
    next.setDate(d.getDate() + days);
    return next;
  }

  // ── Order-by cutoff + business days (mirror: delivery-date/runtime.ts) ──
  // Store time: Liquid bakes the shop's UTC offset into data-delivery-tz, and
  // shifting `now` by the difference makes local getters read store time.
  function storeNow(tz) {
    var now = new Date();
    var m = tz ? /^([+-])(\d{2}):?(\d{2})$/.exec(String(tz).trim()) : null;
    if (!m) return now;
    var store = (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
    var local = -now.getTimezoneOffset();
    return new Date(now.getTime() + (store - local) * 60000);
  }

  function isWeekend(d) {
    return d.getDay() === 0 || d.getDay() === 6;
  }

  function addWorkingDays(d, days, business) {
    if (!business) return addDays(d, days);
    var next = new Date(d);
    var left = days;
    while (left > 0) {
      next.setDate(next.getDate() + 1);
      if (!isWeekend(next)) left--;
    }
    return next;
  }

  function cutoffOn(day, cutoff) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(cutoff || "");
    if (!m) return null;
    var c = new Date(day);
    c.setHours(parseInt(m[1], 10), parseInt(m[2], 10), 0, 0);
    return c;
  }

  function orderDay(now, cutoff, business) {
    var day = new Date(now);
    var c = cutoffOn(now, cutoff);
    if (c && now >= c) day.setDate(day.getDate() + 1);
    if (business) while (isWeekend(day)) day.setDate(day.getDate() + 1);
    return day;
  }

  function cutoffLeft(now, cutoff, business) {
    var c = cutoffOn(now, cutoff);
    if (!c) return "";
    if (now >= c) c.setDate(c.getDate() + 1);
    if (business) while (isWeekend(c)) c.setDate(c.getDate() + 1);
    var mins = Math.max(0, Math.floor((c.getTime() - now.getTime()) / 60000));
    var h = Math.floor(mins / 60);
    if (h >= 24) return Math.floor(h / 24) + "d " + (h % 24) + "h";
    return h > 0 ? h + "h " + (mins % 60) + "m" : (mins % 60) + "m";
  }

  function formatRange(base, minDays, maxDays, business, locale, format) {
    var opts = formatOptions(format);
    function fmt(date) {
      try {
        return new Intl.DateTimeFormat(locale, opts).format(date);
      } catch (e) {
        return new Intl.DateTimeFormat("en-US", opts).format(date);
      }
    }
    var start = fmt(addWorkingDays(base, minDays, business));
    if (minDays === maxDays) return start;
    var end = fmt(addWorkingDays(base, maxDays, business));
    return start + " - " + end;
  }

  function setup(el) {
    if (el.dataset.dmInit) return;
    el.dataset.dmInit = "1";

    var dispatchedMin =
      parseInt(el.getAttribute("data-delivery-dispatched-min") || "0", 10) || 0;
    var dispatchedMax =
      parseInt(el.getAttribute("data-delivery-dispatched-max") || "0", 10) || 0;
    var deliveredMin =
      parseInt(el.getAttribute("data-delivery-delivered-min") || "0", 10) || 0;
    var deliveredMax =
      parseInt(el.getAttribute("data-delivery-delivered-max") || "0", 10) || 0;
    var format = el.getAttribute("data-delivery-format") || "short";
    var cutoff = el.getAttribute("data-delivery-cutoff") || "";
    var business = el.getAttribute("data-delivery-business-days") === "true";
    var tz = el.getAttribute("data-delivery-tz");

    var locale = pickLocale();

    function writeAll(key, value) {
      var nodes = el.querySelectorAll('[data-bind="delivery.' + key + '"]');
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].textContent !== value) nodes[i].textContent = value;
      }
    }

    function run() {
      // Store time only when a cutoff or business days make the store's
      // clock decide the day. A plain window counts from the shopper's today,
      // as it always has: shifting it to store time moved the dates by a day
      // for a shopper far from the store around midnight.
      var now = cutoff || business ? storeNow(tz) : new Date();
      var base = orderDay(now, cutoff, business);
      writeAll("now", formatRange(now, 0, 0, false, locale, format));
      writeAll("dispatched", formatRange(base, dispatchedMin, dispatchedMax, business, locale, format));
      writeAll("delivered", formatRange(base, deliveredMin, deliveredMax, business, locale, format));
      writeAll("cutoff", cutoffLeft(now, cutoff, business));
    }
    run();
    // Only a cutoff moves within a visit — tick it every 30s.
    if (cutoff) setInterval(run, 30000);
  }

  document.querySelectorAll("dm-delivery-date").forEach(setup);
})();
