/* overlay.js — read-only. On network errors it keeps showing the last score. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MIN_RATIO = 3 / 5.2; // smallest name size vs the size in overlay.css

  // Shrink a long player or team name until it fits; below the minimum it is cut with "…".
  function fit(el) {
    el.style.fontSize = '';
    if (el.scrollWidth > el.clientWidth) {
      const base = parseFloat(getComputedStyle(el).fontSize);
      el.style.fontSize = Math.max(base * MIN_RATIO, base * 0.98 * el.clientWidth / el.scrollWidth) + 'px';
    }
  }
  const fitNames = () => ['homeName', 'awayName', 'homeClub', 'awayClub'].forEach((id) => fit($(id)));

  Api.poll(function (s) {
    let changed = $('board').hidden;
    $('board').hidden = false;
    for (const f of ['homeName', 'awayName', 'homeClub', 'awayClub', 'home', 'away', 'homeWins', 'awayWins', 'info']) {
      const text = String(s[f] ?? '');
      if ($(f).textContent !== text) { $(f).textContent = text; changed = true; }
    }
    $('bar').classList.toggle('no-teams', !s.homeClub && !s.awayClub);
    if (changed) fitNames(); // wider scores change the space left for names
  });
  addEventListener('resize', fitNames);
})();
