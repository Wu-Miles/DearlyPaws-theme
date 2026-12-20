/**
 * dm-countdown.js — `<dm-countdown>` custom element. Single source of
 * truth for both surfaces (storefront `<script src>` + the editor iframe via
 * `canvas/runtime-scripts.ts` — see `src/components/builder/AGENTS.md`
 * "Atom interactivity"). Fills `[data-bind="countdown.<unit>"]` descendants
 * once per second.
 *
 * Deadline modes (`data-countdown-mode`) — an urgency timer must not lie:
 *   date       every visitor counts down to the merchant's `data-countdown-
 *              ends-at` (ISO instant). No date → claims nothing (`unset`).
 *   evergreen  per visitor: `data-countdown-duration` seconds from their
 *              FIRST view, persisted in localStorage — it never restarts.
 *              Not persisted on a builder surface (edit / preview), which
 *              shows what a first-time visitor sees.
 *   daily      counts to the next daily cut-off: `data-countdown-daily-time`
 *              ("14:00"; absent = midnight) on the days listed in
 *              `data-countdown-daily-days` ("1,2,3,4,5", 0 = Sunday; absent =
 *              every day), read on the visitor's clock or, with
 *              `data-countdown-daily-clock="store"`, on the shop's
 *              (`data-countdown-tz`, baked by Liquid). It never ends: at zero
 *              it rolls to the next cut-off.
 *   duration   LEGACY (also: no mode attribute at all, i.e. every node
 *              published before modes existed): restarts on each page load,
 *              freezes at 00. Unchanged on purpose — a merchant opts out by
 *              picking another mode.
 *
 * `[data-bind="countdown.day"]` reads the day the timer runs out, in words
 * ("today", "tomorrow", "Monday"), in the page language — the ship-by line.
 *
 * State (`data-countdown-state`, read by dm-theme.css § countdown):
 *   running | ended | unset. A date / evergreen timer that reaches zero is
 *   `ended` and follows `data-countdown-expired-action`:
 *     hide (default)  the timer is hidden
 *     hide-section    its whole Section is hidden (`data-dm-countdown-ended`
 *                     on the section) — the "Sale ends in" copy goes with it
 *     message         the digits are replaced by `data-countdown-expired-text`
 *     restart         evergreen only: a fresh window starts for that visitor
 *                     (persisted like the first one); the timer keeps running
 *     hold            stays visible at zero (`data-countdown-state="held"`)
 *   The edit canvas never hides anything (the merchant must reach it); it
 *   dims an ended / unset timer instead.
 *
 * Attribute changes (the merchant editing the toolbar / Inspector) restart
 * the timer in place — observedAttributes, no remount needed.
 */
(function () {
  if (window.__dmCountdownInit) return;
  window.__dmCountdownInit = true;

  var FORMAT_UNITS = {
    dhms: ["days", "hours", "minutes", "seconds"],
    hms: ["hours", "minutes", "seconds"],
    hm: ["hours", "minutes"],
    ms: ["minutes", "seconds"],
    s: ["seconds"],
  };

  // A builder surface — no per-visitor persistence there.
  function simulated() {
    var html = document.documentElement;
    return (
      html.hasAttribute("data-dm-edit") || html.hasAttribute("data-dm-preview")
    );
  }

  // Per-visitor deadline for an evergreen timer. localStorage can throw
  // (private mode, blocked storage) — then the deadline lives for this page
  // view only, which is still never a silent restart mid-view.
  var memoryDeadlines = Object.create(null);
  function evergreenDeadline(key, durationMs) {
    var storageKey = "dm-countdown:" + key;
    if (!simulated()) {
      try {
        var stored = parseInt(window.localStorage.getItem(storageKey), 10);
        if (isFinite(stored) && stored > 0) return stored;
        var fresh = Date.now() + durationMs;
        window.localStorage.setItem(storageKey, String(fresh));
        return fresh;
      } catch (_) {}
    }
    if (!memoryDeadlines[storageKey]) memoryDeadlines[storageKey] = Date.now() + durationMs;
    return memoryDeadlines[storageKey];
  }

  // Stable per-countdown key: the published block id when Liquid passes one,
  // else the page path + this timer's position among the page's timers.
  // The duration rides along, so changing it gives visitors a fresh window
  // instead of keeping one sized for the old length.
  function keyFor(el, durationSeconds) {
    var explicit = el.getAttribute("data-countdown-key");
    var base = explicit;
    if (!base) {
      var all = document.querySelectorAll("dm-countdown");
      var index = Array.prototype.indexOf.call(all, el);
      base = window.location.pathname + "#" + index;
    }
    return base + ":" + durationSeconds;
  }

  // A fresh evergreen window (expired-action `restart`), persisted like the
  // first one so a reload mid-window keeps counting instead of restarting.
  function restartEvergreen(key, durationMs) {
    var storageKey = "dm-countdown:" + key;
    var fresh = Date.now() + durationMs;
    if (!simulated()) {
      try {
        window.localStorage.setItem(storageKey, String(fresh));
      } catch (_) {}
    }
    memoryDeadlines[storageKey] = fresh;
    return fresh;
  }

  // ── daily mode ──
  // Minutes to add to the visitor's clock to read the shop's ("+0100").
  // 0 when the timer runs on the visitor's clock or the offset is unknown
  // (the builder canvas has no shop offset: it previews on the browser's).
  function clockShiftMs(el) {
    if (el.getAttribute("data-countdown-daily-clock") !== "store") return 0;
    var m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(el.getAttribute("data-countdown-tz") || "").trim());
    if (!m) return 0;
    var store = (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
    return (store + new Date().getTimezoneOffset()) * 60000;
  }

  // "1,2,3,4,5" → { 1: true, … }; null = every day.
  function parseDays(raw) {
    var out = null;
    String(raw || "").split(",").forEach(function (part) {
      var n = parseInt(part, 10);
      if (isFinite(n) && n >= 0 && n <= 6) {
        if (!out) out = {};
        out[n] = true;
      }
    });
    return out;
  }

  // The next daily cut-off strictly after now: { at: epoch ms, days: how many
  // calendar days ahead its day is (0 = today) }. Midnight is the END of a
  // day (24:00), so "ends today" counts to tonight.
  function dailyTarget(el) {
    var shift = clockShiftMs(el);
    var wall = new Date(Date.now() + shift); // local getters read the chosen clock
    var m = /^(\d{1,2}):(\d{2})$/.exec(el.getAttribute("data-countdown-daily-time") || "");
    var hours = m ? Math.min(23, parseInt(m[1], 10)) : 24;
    var minutes = m ? Math.min(59, parseInt(m[2], 10)) : 0;
    var allowed = parseDays(el.getAttribute("data-countdown-daily-days"));
    for (var i = 0; i < 8; i++) {
      var day = new Date(wall.getFullYear(), wall.getMonth(), wall.getDate() + i);
      if (allowed && !allowed[day.getDay()]) continue;
      var cut = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
      if (cut.getTime() > wall.getTime()) return { at: cut.getTime() - shift, days: i };
    }
    return { at: NaN, days: 0 };
  }

  // "today" / "tomorrow" / a weekday / a date, in the page language.
  function pageLocale() {
    var tag = (window.Shopify && window.Shopify.locale) || document.documentElement.getAttribute("lang") || "en";
    return String(tag).replace("_", "-");
  }
  function dayLabel(daysAhead, date) {
    var locale = pageLocale();
    try {
      if (daysAhead <= 1 && typeof Intl.RelativeTimeFormat === "function") {
        return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(daysAhead, "day");
      }
      if (daysAhead < 7) return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
      return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
    } catch (_) {
      return daysAhead === 0 ? "today" : daysAhead === 1 ? "tomorrow" : date.toDateString();
    }
  }

  function sectionOf(el) {
    return el.closest('[data-atom-type="section"]');
  }

  class DmCountdown extends HTMLElement {
    static get observedAttributes() {
      return [
        "data-countdown-mode",
        "data-countdown-ends-at",
        "data-countdown-duration",
        "data-countdown-pad",
        "data-countdown-format",
        "data-countdown-expired-action",
        "data-countdown-daily-time",
        "data-countdown-daily-days",
        "data-countdown-daily-clock",
      ];
    }

    connectedCallback() {
      // A ticking figure: assistive tech reads it on demand, never every
      // second (`role="timer"` is `aria-live="off"` by default).
      if (!this.hasAttribute("role")) this.setAttribute("role", "timer");
      this._start();
    }

    attributeChangedCallback() {
      if (this.isConnected && this._dmStarted) this._start();
    }

    disconnectedCallback() {
      // Stop the timer when the element leaves the DOM so a removed
      // countdown doesn't keep firing setInterval forever.
      this._stop();
      this._dmStarted = false;
    }

    _stop() {
      if (this._dmIntervalId) {
        clearInterval(this._dmIntervalId);
        this._dmIntervalId = 0;
      }
      var section = sectionOf(this);
      if (section && section.__dmEndedBy === this) {
        section.removeAttribute("data-dm-countdown-ended");
        section.__dmEndedBy = null;
      }
    }

    _setState(state) {
      if (this.getAttribute("data-countdown-state") !== state) {
        this.setAttribute("data-countdown-state", state);
      }
    }

    _start() {
      this._stop();
      this._dmStarted = true;

      var el = this;
      var mode = el.getAttribute("data-countdown-mode") || "duration";
      var durationSeconds =
        parseInt(el.getAttribute("data-countdown-duration") || "0", 10) || 0;
      var padDigits =
        (el.getAttribute("data-countdown-pad") || "two") === "two" ? 2 : 1;
      var format = el.getAttribute("data-countdown-format") || "hms";
      var units = FORMAT_UNITS[format] || FORMAT_UNITS.hms;
      var legacy = mode !== "date" && mode !== "evergreen" && mode !== "daily";
      var evergreenKey = mode === "evergreen" ? keyFor(el, durationSeconds) : "";
      // How many calendar days ahead the daily cut-off's day is (0 = today).
      var dailyDays = -1;

      var targetMs = NaN;
      if (mode === "date") {
        targetMs = Date.parse(el.getAttribute("data-countdown-ends-at") || "");
      } else if (mode === "evergreen") {
        targetMs = evergreenDeadline(evergreenKey, durationSeconds * 1000);
      } else if (mode === "daily") {
        var first = dailyTarget(el);
        targetMs = first.at;
        dailyDays = first.days;
      } else {
        targetMs = Date.now() + durationSeconds * 1000;
      }

      function pad(n) {
        var s = String(n);
        while (s.length < padDigits) s = "0" + s;
        return s;
      }

      function writeAll(key, value) {
        var nodes = el.querySelectorAll('[data-bind="countdown.' + key + '"]');
        for (var i = 0; i < nodes.length; i++) {
          if (nodes[i].textContent !== value) nodes[i].textContent = value;
        }
      }

      // `countdown.day`: the day the timer runs out, in words. A daily
      // cut-off names ITS day ("today" until tonight's midnight cut-off);
      // every other mode names the calendar day of the deadline.
      function writeDay() {
        if (!el.querySelector('[data-bind="countdown.day"]')) return;
        var target = new Date(targetMs);
        var ahead = dailyDays;
        if (ahead < 0) {
          var now = new Date();
          var from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          var to = new Date(target.getFullYear(), target.getMonth(), target.getDate());
          ahead = Math.max(0, Math.round((to.getTime() - from.getTime()) / 86400000));
        } else {
          // Label the cut-off's own day, not the instant (24:00 is tomorrow's date).
          var today = new Date();
          target = new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead);
        }
        writeAll("day", dayLabel(ahead, target));
      }

      if (!isFinite(targetMs)) {
        // A date timer with no date: nothing to count to, nothing to claim.
        for (var u = 0; u < units.length; u++) writeAll(units[u], pad(0));
        el._setState("unset");
        return;
      }
      writeDay();

      function update() {
        var remainingMs = Math.max(0, targetMs - Date.now());
        // A timer that never ends rolls over at zero: the next daily cut-off,
        // or (evergreen + `restart`) a fresh window for this visitor.
        if (remainingMs <= 0) {
          var rolled = NaN;
          if (mode === "daily") {
            var next = dailyTarget(el);
            rolled = next.at;
            dailyDays = next.days;
          } else if (
            mode === "evergreen" &&
            durationSeconds > 0 &&
            el.getAttribute("data-countdown-expired-action") === "restart"
          ) {
            rolled = restartEvergreen(evergreenKey, durationSeconds * 1000);
          }
          if (isFinite(rolled)) {
            targetMs = rolled;
            remainingMs = Math.max(0, targetMs - Date.now());
            writeDay();
          }
        }
        var totalSeconds = Math.floor(remainingMs / 1000);
        var values = {
          days: Math.floor(totalSeconds / 86400),
          hours: Math.floor((totalSeconds % 86400) / 3600),
          minutes: Math.floor((totalSeconds % 3600) / 60),
          seconds: totalSeconds % 60,
        };
        // The LARGEST unit shown carries the whole remainder — a 3-day
        // deadline on an hh:mm:ss timer reads 71:59:59, not 23:59:59 (which
        // made a 24h timer open at 00:00:00).
        if (units[0] === "hours") values.hours = Math.floor(totalSeconds / 3600);
        else if (units[0] === "minutes") values.minutes = Math.floor(totalSeconds / 60);
        else if (units[0] === "seconds") values.seconds = totalSeconds;

        for (var i = 0; i < units.length; i++) {
          writeAll(units[i], pad(values[units[i]]));
        }

        if (remainingMs > 0) {
          el._setState("running");
          return;
        }
        if (el._dmIntervalId) {
          clearInterval(el._dmIntervalId);
          el._dmIntervalId = 0;
        }
        if (legacy) return; // legacy: freeze at 00, exactly as before
        // `hold`: the timer stays on the page at zero (never hidden, never dimmed).
        if (el.getAttribute("data-countdown-expired-action") === "hold") {
          el._setState("held");
          return;
        }
        el._setState("ended");
        if (el.getAttribute("data-countdown-expired-action") === "hide-section") {
          var section = sectionOf(el);
          if (section) {
            section.setAttribute("data-dm-countdown-ended", "");
            section.__dmEndedBy = el;
          }
        }
      }

      update();
      if (el.getAttribute("data-countdown-state") === "running") {
        el._dmIntervalId = setInterval(update, 1000);
      }
    }
  }

  customElements.define("dm-countdown", DmCountdown);
})();
