
(() => {
  'use strict';

  const app = document.getElementById('playerApp');
  const cfg = window.IKT_FIREBASE_CONFIG;
  if (!firebase.apps.length) firebase.initializeApp(cfg);
  const db = firebase.database();

  const KEY_ID = 'ikt-a5-player-id';
  const KEY_NAME = 'ikt-a5-player-name';

  const state = {
    playerId: localStorage.getItem(KEY_ID) || '',
    name: localStorage.getItem(KEY_NAME) || '',
    calibration: null,
    calibrating: false,
    ready: false,
    paused: document.hidden,
    needsResync: true,
    round: null,
    buzzerOpen: false,
    submitted: false,
    submittedAt: null,
    error: '',
    status: 'join'
  };

  let cancelOpenTimer = null;
  let boundBuzzer = null;
  let currentRoundId = null;

  function esc(s='') {
    return String(s).replace(/[&<>"']/g, c => ({
      '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;'
    })[c]);
  }

  function makeId() {
    if (crypto?.randomUUID) return crypto.randomUUID().replace(/-/g,'').slice(0,18);
    return 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  async function registerPlayer(extra={}) {
    if (!state.playerId || !state.name) return;
    await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`).update({
      name: state.name,
      ready: Boolean(state.ready && !state.paused && !state.needsResync),
      paused: Boolean(state.paused),
      bestRttMs: state.calibration?.bestRttMs ?? null,
      lastSeenAt: firebase.database.ServerValue.TIMESTAMP,
      ...extra
    });
  }

  function render() {
    if (!state.name) {
      app.innerHTML = `
        <div class="a5-player-shell">
          <div class="a5-player-card join">
            <img src="assets/compact_logo.png" class="a5-player-logo" alt="I KNOW THAT!">
            <div class="a5-kicker">PLAYER BUZZER · CODE BUZZ</div>
            <h1>YOUR NAME</h1>
            <input id="nameInput" maxlength="24" autocomplete="name" placeholder="Enter your name">
            <button class="a5-btn start" id="joinBtn">JOIN BUZZER</button>
            <p class="a5-note">Keep this page open and keep your phone awake while playing.</p>
          </div>
        </div>`;
      bindJoin();
      return;
    }

    let status = 'WAITING FOR HOST';
    let sub = 'Keep this screen open.';
    let klass = 'waiting';
    let label = 'WAITING';
    let disabled = true;

    if (state.paused) {
      status = 'BUZZER PAUSED';
      sub = 'KEEP THIS SCREEN OPEN';
      klass = 'paused';
      label = 'PAUSED';
    } else if (state.calibrating || state.needsResync) {
      status = 'SYNCING BUZZER';
      sub = 'Calibrating this phone to Firebase server time…';
      klass = 'locked';
      label = 'SYNCING';
    } else if (!state.round) {
      status = 'READY';
      sub = `Code BUZZ · sync ${Math.round(state.calibration?.bestRttMs||0)} ms`;
      klass = 'waiting';
      label = 'READY';
    } else if (state.submitted) {
      status = 'BUZZ RECEIVED';
      sub = 'Host is checking the race order.';
      klass = 'queued';
      label = 'BUZZED!';
    } else if (!state.buzzerOpen) {
      status = 'READ THE QUESTION';
      sub = 'WAIT FOR GO';
      klass = 'locked';
      label = 'GET READY';
    } else {
      status = 'GO!';
      sub = 'Tap now.';
      klass = 'live';
      label = 'BUZZ!';
      disabled = false;
    }

    app.innerHTML = `
      <div class="a5-player-shell">
        <div class="a5-player-top">
          <div><span>PLAYER</span><b>${esc(state.name)}</b></div>
          <div><span>CODE</span><b>BUZZ</b></div>
        </div>

        <main class="a5-player-main">
          <img src="assets/compact_logo.png" class="a5-player-logo small" alt="I KNOW THAT!">
          <div class="phone-status">${esc(status)}</div>
          <div class="phone-sub">${esc(sub)}</div>

          <button id="buzzerBtn" class="a5-giant-buzzer ${klass}" ${disabled?'disabled':''}>
            ${esc(label)}
          </button>

          <div class="a5-player-metrics">
            <span>Timing</span>
            <b>${state.calibration ? `${state.calibration.bestRttMs.toFixed(1)} ms best RTT` : 'not synced'}</b>
          </div>

          <div class="a5-row">
            <button class="a5-btn secondary" id="resyncBtn" ${state.calibrating?'disabled':''}>RESYNC</button>
            <button class="a5-btn ghost" id="changeNameBtn">CHANGE NAME</button>
          </div>

          ${state.error ? `<div class="a5-error">${esc(state.error)}</div>` : ''}
        </main>
      </div>
    `;

    bindPlayerControls();
  }

  function bindJoin() {
    document.getElementById('joinBtn')?.addEventListener('click', async () => {
      const name = (document.getElementById('nameInput')?.value || '').trim();
      if (!name) return;

      state.playerId = state.playerId || makeId();
      state.name = name;
      localStorage.setItem(KEY_ID, state.playerId);
      localStorage.setItem(KEY_NAME, state.name);

      render();
      await resync();
    });
  }

  function bindPlayerControls() {
    document.getElementById('resyncBtn')?.addEventListener('click', resync);
    document.getElementById('changeNameBtn')?.addEventListener('click', async () => {
      try { await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`).remove(); } catch {}
      localStorage.removeItem(KEY_NAME);
      state.name = '';
      state.ready = false;
      render();
    });

    const btn = document.getElementById('buzzerBtn');
    if (btn) {
      boundBuzzer = IKT_BUZZER.bindBuzzer(
        btn,
        () => ({
          enabled: state.buzzerOpen && !state.paused && !state.needsResync && !state.submitted,
          roundId: state.round?.roundId,
          buzzerOpensAt: state.round?.buzzerOpensAt,
          playerId: state.playerId,
          playerName: state.name
        }),
        tapServerMs => {
          state.submitted = true;
          state.submittedAt = tapServerMs;
          render();
        }
      );
    }
  }

  async function resync() {
    if (!state.name || state.calibrating || state.paused) return;
    state.error = '';
    state.calibrating = true;
    state.needsResync = true;
    state.ready = false;
    IKT_BUZZER.clearCalibration();
    render();
    await registerPlayer({ ready:false });

    try {
      state.calibration = await IKT_BUZZER.calibrate(state.playerId);
      state.needsResync = false;
      state.ready = true;
      await registerPlayer();
    } catch (err) {
      state.error = err.message || String(err);
      state.ready = false;
      state.needsResync = true;
      await registerPlayer({ ready:false });
    } finally {
      state.calibrating = false;
      render();
    }
  }

  function scheduleRound(session) {
    if (!session?.roundId || !Number.isFinite(Number(session.buzzerOpensAt))) return;
    if (currentRoundId === session.roundId) return;

    currentRoundId = session.roundId;
    state.round = {
      roundId: session.roundId,
      buzzerOpensAt: Number(session.buzzerOpensAt)
    };
    state.buzzerOpen = false;
    state.submitted = false;
    state.submittedAt = null;

    if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }

    if (!state.ready || state.paused || state.needsResync || !IKT_BUZZER.isCalibrated()) {
      render();
      return;
    }

    cancelOpenTimer = IKT_BUZZER.enableAt(state.round.buzzerOpensAt, () => {
      // A backgrounded phone is never allowed to re-enter mid-round.
      if (state.paused || state.needsResync) return;
      if (currentRoundId !== state.round?.roundId) return;
      state.buzzerOpen = true;
      render();
    });

    render();
  }

  IKT_BUZZER.watchVisibility({
    onHidden: async () => {
      state.paused = true;
      state.ready = false;
      state.needsResync = true;
      state.buzzerOpen = false;
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
      IKT_BUZZER.clearCalibration();
      render();
      try { await registerPlayer({ paused:true, ready:false }); } catch {}
    },
    onVisible: async () => {
      state.paused = false;
      render();
      // Do not trust the previous anchor after a background/lock transition.
      await resync();
    }
  });

  window.addEventListener('ikt-buzz-error', evt => {
    state.submitted = false;
    state.error = evt.detail?.message || String(evt.detail || 'Buzz failed.');
    render();
  });

  db.ref(`sessions/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    const session = snap.val();
    if (!session) {
      state.round = null;
      state.buzzerOpen = false;
      currentRoundId = null;
      render();
      return;
    }
    scheduleRound(session);
  });

  setInterval(() => {
    if (state.name) registerPlayer().catch(()=>{});
  }, 15000);

  render();
  if (state.name && !state.paused) resync();
})();
