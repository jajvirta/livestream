/* control.js — scorekeeper page. Sends intents ("home +1"), never totals, so
 * several people can score at once. Open once as control.html#key=SECRET to
 * store the key on the device. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEY = 'livestream.key';
  const store = {
    get() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } },
    set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* private mode */ } },
  };

  let key = store.get();
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('key');
  if (fromLink) {
    key = fromLink;
    store.set(key);
    history.replaceState(null, '', location.pathname + location.search); // don't leave it in the address bar
  }

  $('match').textContent = Api.match;
  let pending = 0, online = true;

  function status() {
    $('status').textContent = !online ? 'No connection' : pending ? 'Sending…' : 'Live';
    $('status').className = online ? '' : 'bad';
  }

  function render(s) {
    for (const f of ['homeName', 'awayName', 'home', 'away', 'homeWins', 'awayWins']) $(f).textContent = s[f];
    $('homeClub').textContent = s.homeClub || 'Team 1';
    $('awayClub').textContent = s.awayClub || 'Team 2';
    for (const form of [$('edit'), $('fix')]) {
      if (form.contains(document.activeElement) || form.dataset.dirty) continue; // don't overwrite typing
      for (const input of form.elements) if (input.name) input.value = s[input.name];
    }
  }

  async function send(intent) {
    pending++; status();
    $('error').textContent = '';
    try {
      render(await Api.send(key, intent));
      online = true;
      return true;
    } catch (e) {
      if (e.status === 401) { logout('That key was not accepted.'); return false; }
      // Without a reply we can't know whether it counted, so never resend automatically.
      $('error').textContent = e.status && e.status < 500
        ? 'Not saved: ' + e.message
        : 'Not confirmed. Check the score before tapping again.';
      return false;
    } finally { pending--; status(); }
  }

  function logout(message) {
    $('app').hidden = true;
    $('login').hidden = false;
    $('status').textContent = message || '';
    $('status').className = message ? 'bad' : '';
  }

  let polling = false;
  async function start() {
    try { render(await Api.send(key, { action: 'check' })); }
    catch (e) {
      if (e.status === 401) return logout('That key was not accepted.');
      online = false;
    }
    store.set(key);
    $('login').hidden = true;
    $('app').hidden = false;
    status();
    if (polling) return;
    polling = true;
    Api.poll(function (s) { online = true; render(s); if (!$('app').hidden) status(); },
             function () { online = false; if (!$('app').hidden) status(); });
  }

  document.querySelectorAll('.team').forEach(function (el) {
    [1, -1].forEach(function (delta) {
      const b = document.createElement('button');
      b.textContent = delta > 0 ? '+1' : '−1';
      if (delta > 0) b.className = 'plus';
      b.onclick = () => send({ action: 'add', team: el.dataset.team, delta: delta });
      el.querySelector('.buttons').append(b);
    });
  });

  $('login').onsubmit = function (e) { e.preventDefault(); key = $('key').value.trim(); start(); };
  for (const id of ['edit', 'fix']) {
    $(id).oninput = function () { this.dataset.dirty = '1'; };
    $(id).onsubmit = async function (e) {
      e.preventDefault();
      const intent = { action: 'set' };
      for (const i of this.elements) if (i.name) intent[i.name] = i.type === 'number' ? Number(i.value) : i.value;
      if (await send(intent)) { delete this.dataset.dirty; if (document.activeElement) document.activeElement.blur(); }
    };
  }
  $('reset').onclick = function () { if (confirm('Reset the racks to 0–0? The team score is kept.')) send({ action: 'reset' }); };
  $('resetAll').onclick = function () {
    if (confirm('Reset both the racks and the team score to 0–0?')) send({ action: 'set', home: 0, away: 0, homeWins: 0, awayWins: 0 });
  };

  if (key) start(); else logout();
})();
