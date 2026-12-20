/**
 * Dropmagic Media — single source of truth for both surfaces.
 *
 * - Storefront: loaded via Liquid `<script src>` in `dm-page.liquid`.
 * - Editor canvas: `?raw`-imported in
 *   `src/components/builder/canvas/runtime-scripts.ts` and injected as
 *   inline `<script>.textContent` into the iframe doc.
 *
 * The Media atom's video wrapper is a plain `<div data-media-video-style>`
 * (not a custom element), so behavior is attached via delegated document
 * click handlers — same model as `dm-option-picker.js`. Delegation on
 * `document` self-heals across json-render re-keys (the listener never
 * moves) and the init flag below makes re-injection a no-op. Two styles
 * are interactive:
 *   - `silent`  — autoplaying muted loop; click toggles mute/unmute
 *                 (`dm-unmuted` flips the speaker glyph). In the edit
 *                 canvas (`data-dm-edit`) only the speaker button toggles —
 *                 a click on the video is a selection click.
 *   - `minimal` — a poster with a CSS play glyph. First click plays WITH
 *                 sound (minimal is not muted) and reveals the browser's
 *                 native controls (volume, scrubber, fullscreen);
 *                 `dm-playing` hides the glyph. Any pause/end reverts to the
 *                 clean poster (controls off, glyph back) — including the
 *                 pause() dm-dialog.js fires on close.
 *   - `reel`    — the UGC / creator-card player: a muted loop with sound +
 *                 pause buttons, playing only while on screen (see below).
 * `native` uses the browser's own `controls` always, so it needs no handler.
 * Every video style also gets the failed-media fallback (`dm-failed`).
 *
 * Plain ES2017, no transpilation. IIFE-wrapped. Idempotent (re-running
 * is a no-op).
 */
(function () {
  if (window.__dmMediaInit) return;
  window.__dmMediaInit = true;

  // The edit canvas sets `data-dm-edit` on <html> (iframe-canvas.tsx).
  function isEdit() {
    return document.documentElement.hasAttribute('data-dm-edit');
  }

  // Video silent style: click to toggle mute/unmute. Storefront: the whole
  // video is the toggle. Edit canvas: a click on the video SELECTS the atom,
  // so only the speaker button toggles — its pseudos are hit targets (see
  // the `pointer-events: auto` rule in dm-theme.css), so `e.target` is the
  // glyph layer rather than the <video>.
  document.addEventListener('click', function (e) {
    var wrapper = e.target.closest('[data-media-video-style="silent"]');
    if (!wrapper) return;
    if (isEdit() && !e.target.hasAttribute('data-media-glyph')) return;
    var video = wrapper.querySelector('video');
    if (!video) return;
    video.muted = !video.muted;
    wrapper.classList.toggle('dm-unmuted', !video.muted);
  });

  // Video minimal style: a poster with a play glyph. First click turns it
  // into a real player — reveal the browser's native controls (volume,
  // scrubber, fullscreen) and play WITH sound (minimal is not muted). While
  // playing, the native bar owns play/pause/volume, so we bail early. Any
  // pause/end reverts to the clean poster: controls off, glyph back.
  document.addEventListener('click', function (e) {
    var wrapper = e.target.closest('[data-media-video-style="minimal"]');
    if (!wrapper) return;
    var video = wrapper.querySelector('video');
    if (!video) return;
    // Playing → the native control bar handles play/pause/volume itself.
    if (wrapper.classList.contains('dm-playing')) return;
    video.controls = true;
    wrapper.classList.add('dm-playing');
    video.play().catch(function () {});
    // Revert to the clean poster on any pause/end (native pause button, end
    // of clip, or the dialog-close pause()). Bound once per <video>.
    if (!video.__dmMinimalRevertBound) {
      video.__dmMinimalRevertBound = true;
      var revert = function () {
        video.controls = false;
        wrapper.classList.remove('dm-playing');
      };
      video.addEventListener('pause', revert);
      video.addEventListener('ended', revert);
    }
  });

  // ── reel ──────────────────────────────────────────────────────────────────
  // The vertical-feed player (UGC / creator cards): a muted loop with two real
  // buttons in the top-right corner — sound and pause — and a centred play
  // glyph while paused (`dm-paused`). A tap on the video itself plays /
  // pauses (storefront; in the edit canvas a click on the video selects it,
  // so only the buttons act — same split as `silent`).
  //
  // Autoplay rides the `autoplay` attribute (works before this script runs);
  // this layer adds:
  //   - on-screen playback: every autoplaying style (silent / ambient / reel)
  //     pauses while off screen and resumes when back — invisible on screen,
  //     saves battery and bandwidth on a page with a wall of clips;
  //   - reduced motion: a reel starts still (poster + play glyph) for a
  //     visitor who asked for less motion, and plays on a tap;
  //   - a press of pause is the visitor's: the viewport never restarts it.
  // Videos are discovered by their own `play` event (captured on the
  // document: autoplay announces each one), so a video the editor re-renders
  // registers itself again.
  var AUTOLOOP = '[data-media-video-style="silent"],[data-media-video-style="ambient"],[data-media-video-style="reel"]';
  var REEL = '[data-media-video-style="reel"]';

  function t(key, fallback) {
    var dm = window.dropmagic;
    return dm && dm.t ? dm.t(key) : fallback;
  }

  // Mirror the video's real state onto the wrapper + the buttons' names.
  function syncReel(wrapper, video) {
    wrapper.classList.toggle('dm-paused', video.paused);
    wrapper.classList.toggle('dm-unmuted', !video.muted);
    var sound = wrapper.querySelector('[data-media-control="sound"]');
    var play = wrapper.querySelector('[data-media-control="play"]');
    if (sound) sound.setAttribute('aria-label', video.muted ? t('videoUnmute', 'Unmute') : t('videoMute', 'Mute'));
    if (play) play.setAttribute('aria-label', video.paused ? t('videoPlay', 'Play') : t('videoPause', 'Pause'));
  }

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var io = 'IntersectionObserver' in window
    ? new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          var video = entry.target;
          if (!entry.isIntersecting) {
            if (!video.paused) {
              video.__dmOffscreen = true;
              video.pause();
            }
          } else if (video.__dmOffscreen) {
            video.__dmOffscreen = false;
            // Never restart a video the visitor paused.
            if (!video.__dmUserPaused) video.play().catch(function () {});
          }
        });
      }, { threshold: 0.25 })
    : null;

  function register(video) {
    if (video.__dmAutoRegistered) return;
    video.__dmAutoRegistered = true;
    if (io) io.observe(video);
    var reel = video.parentElement && video.parentElement.matches(REEL) ? video.parentElement : null;
    if (reel && reduceMotion && !video.__dmUserStarted) {
      video.__dmUserPaused = true;
      video.pause();
    }
  }

  document.addEventListener('play', function (e) {
    var video = e.target;
    if (!video || video.tagName !== 'VIDEO' || !video.parentElement) return;
    if (!video.parentElement.matches(AUTOLOOP)) return;
    register(video);
    if (video.parentElement.matches(REEL)) syncReel(video.parentElement, video);
  }, true);

  ['pause', 'volumechange'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var video = e.target;
      if (!video || video.tagName !== 'VIDEO' || !video.parentElement) return;
      if (video.parentElement.matches(REEL)) syncReel(video.parentElement, video);
    }, true);
  });

  function togglePlay(video) {
    if (video.paused) {
      video.__dmUserPaused = false;
      video.__dmUserStarted = true;
      video.play().catch(function () {});
    } else {
      video.__dmUserPaused = true;
      video.pause();
    }
  }

  document.addEventListener('click', function (e) {
    var wrapper = e.target.closest(REEL);
    if (!wrapper) return;
    var video = wrapper.querySelector('video');
    if (!video) return;
    var control = e.target.closest('[data-media-control]');
    if (control) {
      // A button inside a link / carousel slide must not navigate or swipe.
      e.preventDefault();
      e.stopPropagation();
      if (control.getAttribute('data-media-control') === 'sound') video.muted = !video.muted;
      else togglePlay(video);
      syncReel(wrapper, video);
      return;
    }
    if (isEdit()) return;
    togglePlay(video);
    syncReel(wrapper, video);
  });

  // ── failed media (every video style) ──────────────────────────────────────
  // A clip that can't load (a 404, an unsupported codec) keeps its poster and
  // drops the controls that would do nothing; with no poster the slot falls
  // back to the empty-media hatch instead of a blank box (`dm-failed`,
  // dm-theme.css). `error` doesn't bubble: captured on the document.
  document.addEventListener('error', function (e) {
    var video = e.target;
    if (!video || video.tagName !== 'VIDEO' || !video.parentElement) return;
    if (!video.parentElement.hasAttribute('data-media-video-style')) return;
    video.parentElement.classList.add('dm-failed');
  }, true);
})();
