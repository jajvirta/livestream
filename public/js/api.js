/* api.js — talks to <app dir>/api/score/{match} (same origin, no CORS).
 * Exposes window.Api. */
(function (global) {
  'use strict';

  const params = new URLSearchParams(location.search);
  const match = (params.get('match') || 'main').toLowerCase();
  const url = new URL('api/score/' + encodeURIComponent(match), location.href.replace(/[?#].*$/, '')).href;
  let last = null; // newest state seen

  // Cached GETs can be older than what a POST just returned: never go back.
  function accept(state) {
    if (!last || state.version >= last.version) last = state;
    return last;
  }

  async function request(options) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(url, Object.assign({ cache: 'no-store', signal: ctl.signal }, options));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(body.error || 'HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return accept(body);
    } finally { clearTimeout(timer); }
  }

  global.Api = {
    match,
    get() { return request(); },
    send(key, intent) {
      return request({
        method: 'POST',
        headers: { 'X-Api-Key': key, 'content-type': 'application/json' },
        body: JSON.stringify(intent),
      });
    },
    // Poll forever; the next request starts only after the previous one ends.
    poll(onState, onError) {
      (async function tick() {
        try { onState(await this.get()); } catch (e) { if (onError) onError(e); }
        setTimeout(tick.bind(this), 1000);
      }).call(this);
    },
  };
})(window);
