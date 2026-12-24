/* Shows how to go on when the phone is too old for the app, which then never starts. */
(function () {
  'use strict';
  /* The title and the text in each language. The build writes the other languages in. */
  /* texts */
  /* prettier-ignore */
  var texts = {"en": ["Please update your phone", "Pitchkin needs iOS 16.4 or later, or Chrome 111 or later. Update your phone or your browser, then open Pitchkin again."]};
  /* end of texts */

  function isNewEnough() {
    try {
      return !!(
        window.CSS &&
        CSS.supports &&
        CSS.supports('color', 'color-mix(in srgb, red, blue)') &&
        window.CompressionStream &&
        navigator.locks &&
        window.indexedDB &&
        window.Intl &&
        Intl.Segmenter &&
        window.structuredClone
      );
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- browsers of that age need the name
    } catch (e) {
      return false;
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
    title.textContent = texts[key][0];
    text.textContent = texts[key][1];
    main.appendChild(title);
    main.appendChild(text);
    document.body.textContent = '';
    document.body.appendChild(main);
  }

  if (isNewEnough()) return;
  window.__pkFloor = false;
  /* The app that would take the secret of a link out of the address never starts. */
  if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
  else show();
})();
