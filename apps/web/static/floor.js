/* Shows how to go on when the phone is too old for the app, or blocks its storage. The app never starts then.
   On every other phone it brings a newer version when this one does not start. */
(function () {
  'use strict';
  /* In each language: title and text for an old phone, then for blocked storage. The build adds languages. */
  /* texts */
  /* prettier-ignore */
  var texts = {"en": ["Please update your phone", "Pitchkin needs iOS 16.4 or later, or Chrome 111 or later. Update your phone or your browser, then open Pitchkin again.", "Pitchkin can't store anything here", "This phone or browser blocks the storage Pitchkin needs. If Lockdown Mode is on, turn it off for this website, then open Pitchkin again."]};
  /* end of texts */

  /* Gives where the texts for this phone start, or -1 when the app can run. */
  function problem() {
    var isNew = false;
    try {
      isNew = !!(
        window.CSS &&
        CSS.supports &&
        CSS.supports('color', 'color-mix(in srgb, red, blue)') &&
        window.CompressionStream
      );
      /* A new phone that lacks these, or lets nobody look at them, is locked down or blocks all storage. */
      if (isNew && !(navigator.locks && window.indexedDB && window.localStorage)) return 2;
      return isNew && window.Intl && Intl.Segmenter && window.structuredClone ? -1 : 0;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- browsers of that age need the name
    } catch (e) {
      return isNew ? 2 : 0;
    }
  }

  function language() {
    var wanted = navigator.languages || [];
    for (var i = 0; i < wanted.length; i += 1) {
      var whole = String(wanted[i]).toLowerCase();
      var names = [whole, whole.split('-')[0]];
      for (var j = 0; j < names.length; j += 1)
        for (var key in texts) if (key.toLowerCase() === names[j]) return key;
    }
    return 'en';
  }

  function show() {
    var key = language();
    var main = document.createElement('main');
    var title = document.createElement('h1');
    var text = document.createElement('p');
    main.className = 'pk-floor';
    main.lang = key;
    title.textContent = texts[key][first];
    text.textContent = texts[key][first + 1];
    main.appendChild(title);
    main.appendChild(text);
    document.body.textContent = '';
    document.body.appendChild(main);
  }

  /* Says whether the page may load again by itself: once a minute at most, and never when the tab cannot
     remember that it did. */
  function mayLoad() {
    try {
      // eslint-disable-next-line no-restricted-syntax -- the clock of the app is not there without the app
      var now = new Date().getTime();
      var past = now - Number(sessionStorage.getItem('rescued_at') || NaN);
      if (past >= 0 && past < 60000) return false;
      sessionStorage.setItem('rescued_at', String(now));
      return true;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- browsers of that age need the name
    } catch (e) {
      return false;
    }
  }

  /* The address with the secret of a link, where the lines at the end took that out of it. */
  var link = '';

  /* A newer version waits until the app lets it take over. An app that does not start never does, and loading
     the page again by hand would bring the same broken one each time. The same goes for a phone that is told
     to be too old: that may be a mistake of this version. */
  function rescue() {
    var workers = navigator.serviceWorker;
    var asked = null;
    if (!workers) return;
    function look() {
      if (window.__pkAlive) return;
      workers.getRegistration().then(
        function (registration) {
          var next = registration && registration.waiting;
          if (!next || next === asked || window.__pkAlive) return;
          asked = next;
          next.addEventListener('statechange', function () {
            /* Without this load the next one by hand brings the new version. */
            if (next.state !== 'activated' || window.__pkAlive || !mayLoad()) return;
            if (link) history.replaceState(history.state, '', link);
            /* The app took the link out of the address before it failed. */
            if (window.__pkBack) window.__pkBack();
            location.reload();
          });
          next.postMessage({ t: 'skip' });
        },
        function () {}
      );
    }
    /* The new version may still be loading when this one fails, so it looks again and again. */
    function wait() {
      setTimeout(function () {
        if (window.__pkAlive) return;
        look();
        wait();
      }, 5000);
    }
    addEventListener('error', look, true);
    addEventListener('unhandledrejection', look);
    wait();
  }

  var first = problem();
  rescue();
  if (first < 0) return;
  window.__pkFloor = false;
  /* The page asks for the app's worker by itself once it is loaded. It would keep an app that never starts. */
  if (navigator.serviceWorker) navigator.serviceWorker.register = function () {};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
  else show();
  /* The app that would take the secret of a link out of the address never starts. The whole address is used,
     because a path that starts with two slashes would be read as another site. */
  try {
    if (location.hash) {
      link = location.href;
      history.replaceState(history.state, '', link.split('#')[0]);
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- browsers of that age need the name
  } catch (e) {
    /* The page is worth more than a clean address. */
  }
})();
