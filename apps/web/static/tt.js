/* Counts policy violations by directive, and refuses every string that would become HTML or script. */
(function () {
  'use strict';
  var counts = {};
  function count(name) {
    counts[name] = (counts[name] || 0) + 1;
  }
  window.__pkCsp = counts;
  document.addEventListener('securitypolicyviolation', function (e) {
    count(e.effectiveDirective || 'unknown');
  });
  if (!window.trustedTypes || !window.trustedTypes.createPolicy) return;
  function refuse() {
    count('require-trusted-types-for');
    throw new TypeError('Pitchkin: a string is not allowed here');
  }
  window.trustedTypes.createPolicy('default', {
    createHTML: refuse,
    createScript: refuse,
    createScriptURL: function (input) {
      var url = new URL(input, location.href);
      if (
        url.origin === location.origin &&
        url.pathname === '/ocr/7.0.0/worker.min.js' &&
        url.search === '' &&
        url.hash === ''
      )
        return url.href;
      return refuse();
    }
  });
})();
