
(() => {
  'use strict';

  const app = document.getElementById('hostApp');
  const cfg = window.IKT_FIREBASE_CONFIG;
  if (!firebase.apps.length) firebase.initializeApp(cfg);
  const db = firebase.database();

  const state = {
    calibrating: false,
    calibrated: false,
    calibration: null,
    players: {},
    roster: {},
    round: null,
    result: null,
    settling: false,
    error: '',
    diagnostics: []
  };

  let cancelOpenTimer = null;
  let resultPromiseRound = null;

  function esc(s='') {
    return String(s).replace(/[&<>"']/g, c => ({
      '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;'
    })[c]);
  }

  function playerUrl() {
    const base = location.href.split('?')[0].split('#')[0];
    return base.replace(/index\.html$/,'') + 'player.html';
  }

  function statusText() {
    if (state.calibrating) return 'CALIBRATING HOST CLOCK…';
    if (!state.calibrated) return 'HOST CLOCK NOT CALIBRATED';
    if (!state.round) return 'READY FOR A ROUND';
    if (state.result) return 'ROUND SETTLED';
    if (state.settling) return 'CHECKING BUZZ ORDER…';
    if (state.round.open) return 'BUZZERS OPEN';
    return 'READING WINDOW';
  }

  function render() {
    const players = Object.values(state.players || {}).sort((a,b) =>
      String(a.name||'').localeCompare(String(b.name||''))
    );

    const round = state.round;
    const result = state.result;
    const openIn = round && !round.open && state.calibrated
      ? Math.max(0, round.buzzerOpensAt - IKT_BUZZER.estimatedServerNow())
      : 0;

    app.innerHTML = `
      <div class="a5-shell">
        <header class="a5-topbar">
          <img src="assets/compact_logo.png" class="a5-logo" alt="I KNOW THAT!">
          <div class="a5-title-block">
            <div class="a5-kicker">BUZZER A5 · FAIRNESS TEST</div>
            <h1>HOST</h1>
          </div>
          <div class="a5-code">CODE <b>BUZZ</b></div>
        </header>

        <main class="a5-host-grid">
          <section class="a5-card">
            <div class="a5-section-title">PLAYER BUZZER PAGE</div>
            <div class="a5-url" id="playerUrl">${esc(playerUrl())}</div>
            <div class="a5-row">
              <button class="a5-btn secondary" id="copyPlayer">COPY PLAYER LINK</button>
              <button class="a5-btn secondary" id="openPlayer">OPEN PLAYER PAGE</button>
            </div>
            <p class="a5-note">The code stays <b>BUZZ</b> on every future test build.</p>
          </section>

          <section class="a5-card">
            <div class="a5-section-title">HOST CLOCK</div>
            <div class="a5-big-status ${state.calibrated?'good':''}">${esc(statusText())}</div>
            ${state.calibration ? `
              <div class="a5-metrics">
                <div><span>Best RTT</span><b>${state.calibration.bestRttMs.toFixed(1)} ms</b></div>
                <div><span>Worst kept</span><b>${state.calibration.worstKeptRttMs.toFixed(1)} ms</b></div>
              </div>` : ''}
            <button class="a5-btn" id="calibrateHost" ${state.calibrating?'disabled':''}>
              ${state.calibrating?'CALIBRATING…':'CALIBRATE / RESYNC HOST'}
            </button>
          </section>

          <section class="a5-card roster-card">
            <div class="a5-section-title">PLAYER NAMES</div>
            <div class="a5-roster-add">
              <input id="rosterNameInput" maxlength="24" placeholder="Enter player name">
              <button class="a5-btn" id="addRosterName">ADD NAME</button>
            </div>
            <div class="a5-roster-list">
              ${Object.entries(state.roster||{}).length
                ? Object.entries(state.roster||{}).map(([id,r])=>`
                    <div class="a5-roster-row">
                      <b>${esc(r.name||'Player')}</b>
                      <span>${r.claimedBy ? 'SELECTED' : 'AVAILABLE'}</span>
                      <button class="a5-remove-name" data-remove-roster="${esc(id)}">REMOVE</button>
                    </div>`).join('')
                : `<div class="a5-empty">Add the names here first. Phones will choose from this list.</div>`
              }
            </div>
          </section>

          <section class="a5-card players-card">
            <div class="a5-section-title">CONNECTED PLAYERS · ${players.length}</div>
            <div class="a5-player-list">
              ${players.length ? players.map(p => `
                <div class="a5-player-row">
                  <span class="dot ${p.ready?'ready':p.paused?'paused':''}"></span>
                  <b>${esc(p.name || 'Player')}</b>
                  <span>${p.paused ? 'PAUSED' : p.ready ? `READY · ${Math.round(p.bestRttMs||0)}ms` : 'CONNECTING'}</span>
                </div>`).join('') : `<div class="a5-empty">Open the Player Buzzer page on two phones and enter names.</div>`}
            </div>
          </section>

          <section class="a5-card round-card">
            <div class="a5-section-title">ROUND CONTROL</div>
            <div class="round-status ${round?.open?'open':''}">
              ${!round ? 'NO ROUND YET' :
                result ? 'ROUND COMPLETE' :
                state.settling ? 'BUZZ RECEIVED · CHECKING ORDER…' :
                round.open ? 'GO! BUZZERS OPEN' :
                `READ THE QUESTION · ${Math.ceil(openIn/1000)}`
              }
            </div>

            <button class="a5-btn start" id="startRound"
              ${(!state.calibrated || state.calibrating || state.settling)?'disabled':''}>
              ${round && !result ? 'START NEW ROUND' : 'START ROUND'}
            </button>

            ${round ? `
              <div class="a5-round-meta">
                <span>Round</span><b>${esc(round.roundId.slice(-6).toUpperCase())}</b>
                <span>Opens at</span><b>${Math.round(round.buzzerOpensAt)}</b>
              </div>` : ''}
          </section>

          <section class="a5-card result-card">
            <div class="a5-section-title">RESULT</div>
            ${!result ? `
              <div class="a5-empty">${state.settling ? 'Waiting 700 ms for competing buzzes…' : 'No result yet.'}</div>
            ` : result.winner ? `
              <div class="winner-name">${esc(result.winnerName || result.winner)}</div>
              <div class="winner-sub">BUZZED FIRST</div>
              ${diagnosticsHtml(result)}
            ` : result.tied?.length ? `
              <div class="tie-title">TIE</div>
              <div class="winner-sub">${result.tied.map(x=>esc(x.playerName||x.playerId)).join(' · ')}</div>
              <div class="a5-note">Within the locked 75 ms tie band. Run another round for the tie-break.</div>
              ${diagnosticsHtml(result)}
            ` : `<div class="a5-empty">No valid buzzes.</div>`}
          </section>

          ${state.error ? `<section class="a5-error">${esc(state.error)}</section>` : ''}
        </main>
      </div>
    `;

    bind();
  }

  function diagnosticsHtml(result) {
    if (!result?.order?.length || !state.round) return '';
    const first = result.order[0];
    return `<div class="diag-table">
      <div class="diag-head"><span>Player</span><span>After Open</span><span>Behind 1st</span><span>Server Receive</span></div>
      ${result.order.map(b => `
        <div class="diag-row">
          <b>${esc(b.playerName || b.playerId)}</b>
          <span>+${(Number(b.tapServerMs)-state.round.buzzerOpensAt).toFixed(1)} ms</span>
          <span>+${(Number(b.tapServerMs)-Number(first.tapServerMs)).toFixed(1)} ms</span>
          <span>${b.receivedAt ? Math.round(Number(b.receivedAt)-Number(first.receivedAt||b.receivedAt))+' ms' : '—'}</span>
        </div>`).join('')}
    </div>`;
  }

  function bind() {
    document.getElementById('copyPlayer')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(playerUrl());
      } catch {
        const el = document.getElementById('playerUrl');
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges(); sel.addRange(range);
      }
    });

    document.getElementById('openPlayer')?.addEventListener('click', () => {
      window.open(playerUrl(), '_blank', 'noopener');
    });

    document.getElementById('calibrateHost')?.addEventListener('click', calibrateHost);
    document.getElementById('startRound')?.addEventListener('click', startRound);

    document.getElementById('addRosterName')?.addEventListener('click', addRosterName);
    document.getElementById('rosterNameInput')?.addEventListener('keydown', e => {
      if(e.key === 'Enter') addRosterName();
    });
    document.querySelectorAll('[data-remove-roster]').forEach(btn => {
      btn.addEventListener('click', () => removeRosterName(btn.dataset.removeRoster));
    });
  }

  async function addRosterName() {
    const input = document.getElementById('rosterNameInput');
    const name = (input?.value || '').trim();
    if (!name) return;

    const duplicate = Object.values(state.roster||{}).some(
      r => String(r.name||'').toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      state.error = 'That player name is already on the list.';
      render();
      return;
    }

    state.error = '';
    try {
      await db.ref(`roster/${IKT_BUZZER.GAME_CODE}`).push({
        name,
        claimedBy: '',
        claimedAt: null,
        createdAt: firebase.database.ServerValue.TIMESTAMP
      });
      if (input) input.value = '';
    } catch (err) {
      state.error = err.message || String(err);
      render();
    }
  }

  async function removeRosterName(rosterId) {
    if (!rosterId) return;
    try {
      await db.ref(`roster/${IKT_BUZZER.GAME_CODE}/${rosterId}`).remove();
    } catch (err) {
      state.error = err.message || String(err);
      render();
    }
  }

  async function calibrateHost() {
    state.error = '';
    state.calibrating = true;
    state.calibrated = false;
    render();

    try {
      state.calibration = await IKT_BUZZER.calibrate('host');
      state.calibrated = true;
    } catch (err) {
      state.error = err.message || String(err);
    } finally {
      state.calibrating = false;
      render();
    }
  }

  async function startRound() {
    if (!state.calibrated || state.calibrating) return;

    state.error = '';
    state.result = null;
    state.settling = false;

    try {
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }

      const created = await IKT_BUZZER.createRound('host');
      state.round = { ...created, open: false };
      render();

      cancelOpenTimer = IKT_BUZZER.enableAt(created.buzzerOpensAt, async () => {
        if (!state.round || state.round.roundId !== created.roundId) return;
        state.round.open = true;
        render();
        try { await IKT_BUZZER.markRoundOpen(created.roundId); } catch (e) { console.warn(e); }
      });

      resultPromiseRound = created.roundId;
      IKT_BUZZER.settleRound(created.roundId, created.buzzerOpensAt, {
        onFirstBuzz: () => {
          if (resultPromiseRound !== created.roundId) return;
          state.settling = true;
          render();
        }
      }).then(async result => {
        if (resultPromiseRound !== created.roundId) return;
        state.result = result;
        state.settling = false;
        render();
        try { await IKT_BUZZER.closeRound(created.roundId, result); } catch (e) { console.warn(e); }
      }).catch(err => {
        state.error = err.message || String(err);
        state.settling = false;
        render();
      });

    } catch (err) {
      state.error = err.message || String(err);
      render();
    }
  }

  db.ref(`players/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    state.players = snap.val() || {};
    render();
  });

  db.ref(`roster/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    state.roster = snap.val() || {};
    render();
  });

  // A5 intentionally calibrates as soon as Host loads.
  render();
  calibrateHost();
})();
