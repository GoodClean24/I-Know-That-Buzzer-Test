
(() => {
  'use strict';

  const app = document.getElementById('playerApp');
  // Family mode hides diagnostics; ?debug=1 restores them for the Host.
  document.body.classList.toggle('a5-family-mode', new URLSearchParams(location.search).get('debug') !== '1');
  const cfg = window.IKT_FIREBASE_CONFIG;
  if (!firebase.apps.length) firebase.initializeApp(cfg);
  const db = firebase.database();

  const KEY_ID = 'ikt-a5-player-id';
  const KEY_NAME = 'ikt-a5-player-name';

  const state = {
    playerId: localStorage.getItem(KEY_ID) || '',
    rosterId: localStorage.getItem('ikt-a5-roster-id') || '',
    name: localStorage.getItem(KEY_NAME) || '',
    roster: {},
    calibration: null,
    calibrating: false,
    refreshing: false,
    labRunning: false,
    labProgress: 0,
    labResult: null,
    ready: false,
    paused: document.hidden,
    needsResync: true,
    round: null,
    buzzerOpen: false,
    submitted: false,
    submittedAt: null,
    buttonOpenedAtServerMs: null,
    error: '',
    status: 'join',
    sittingOut: false,
    weakSync: false,
    reducedAccuracy: false,
    calibratedAtServerMs: null,
    quiet: false,
    activeEligible: false
  };

  let cancelOpenTimer = null;
  let cancelRoundWatch = null;
  let boundBuzzer = null;
  let playerUI = null; // Persistent DOM for the entire selected-name session.
  let changeNameConfirmTimer = null;
  let goFlipServerMs = null;
  let goPaintServerMs = null;
  let currentRoundId = null;
  let roundPreparationToken = 0;
  let cooldownTimer = null;
  let lastReclaimId = null;
  let roundWatchdog = null;
  let lastSettledRoundId = null;
  let ownedRosterClaimId = null;
  let reconnectSerial = 0;
  let reconnectReady = false;
  let abandonedRoundId = null;
  let calibratePromise = null;
  let resyncRequest = 0;
  let idleCalibrationTimer = null;
  let weakRetryTimer = null;
  let weakFailureCount = 0;
  let nextWeakRetryPerf = 0;
  let gettingReady = false;
  let calibrationInFlight = false;
  // A5.9 idle-test log. Available in browser console as IKT_A59_REFRESH_LOG.
  const refreshLog = [];
  window.IKT_A59_REFRESH_LOG = refreshLog;
  function recordRefresh(outcome, candidate=null) {
    const entry = {
      outcome, wallTime: new Date().toISOString(),
      offsetSpreadMs: candidate?.offsetSpreadMs ?? null,
      worstKeptRttMs: candidate?.worstKeptRttMs ?? null,
      ageMs: IKT_BUZZER.getCalibrationDiagnostics()?.ageMs ?? null
    };
    refreshLog.push(entry);
    console.info('[buzzer] background-refresh outcome', entry);
    // Existing player record, no new RTDB rules/path required.
    if (!state.quiet && state.name) registerPlayer({lastRefreshOutcome: entry}).catch(console.warn);
  }
  let lastWallTick = Date.now();
  let lastPerfTick = performance.now();

  function stopIdleCalibration() {
    if (idleCalibrationTimer) clearTimeout(idleCalibrationTimer);
    idleCalibrationTimer=null;
  }
  function scheduleIdleCalibration() {
    stopIdleCalibration();
    if (!state.name || state.quiet || state.paused || state.labRunning) return;
    // Avoid synchronized RTDB bursts; always refresh before Host's 120s gate.
    const age=IKT_BUZZER.getCalibrationDiagnostics()?.ageMs || 0;
    const delay=Math.max(1000,55000+Math.random()*20000-age);
    idleCalibrationTimer=setTimeout(()=>{
      idleCalibrationTimer=null;
      if (!state.quiet && !state.calibrating && !state.refreshing && !state.paused) resync({background:true}).catch(console.warn);
    },delay);
  }
  function scheduleWeakRetry() {
    if (weakRetryTimer) clearTimeout(weakRetryTimer);
    const delays=[30000,60000,120000];
    const delay=delays[Math.min(weakFailureCount,2)];
    weakFailureCount=Math.min(weakFailureCount+1,2);
    nextWeakRetryPerf=performance.now()+delay;
    weakRetryTimer=setTimeout(()=>{
      weakRetryTimer=null;
      if (!state.quiet && !state.paused && !state.calibrating) resync().catch(console.warn);
    },delay);
  }
  const MAX_SYNC_AGE_MS = 120000;
  const MAX_OFFSET_SPREAD_MS = 30;
  const MAX_KEPT_RTT_MS = 150;

  function validCandidate(c, relaxed=false) {
    return Boolean(c && Number.isFinite(c.offsetSpreadMs) &&
      c.offsetSpreadMs <= (relaxed ? 60 : MAX_OFFSET_SPREAD_MS) &&
      (relaxed || c.worstKeptRttMs <= MAX_KEPT_RTT_MS));
  }
  function calibrateCandidate(playerId, cancel) {
    return IKT_BUZZER.calibrate(playerId, cancel, {commit:false});
  }
  function validLiveAnchor() {
    const c=IKT_BUZZER.getCalibrationDiagnostics();
    return Boolean(c && c.ageMs <= MAX_SYNC_AGE_MS &&
      (validCandidate(c) || (state.reducedAccuracy && validCandidate(c,true))));
  }

  function goodCalibration() {
    const c=IKT_BUZZER.getCalibrationDiagnostics();
    return Boolean(c && c.ageMs <= MAX_SYNC_AGE_MS &&
      c.offsetSpreadMs <= MAX_OFFSET_SPREAD_MS && c.worstKeptRttMs <= MAX_KEPT_RTT_MS);
  }


  function esc(s='') {
    return String(s).replace(/[&<>"']/g, c => ({
      '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;'
    })[c]);
  }

  function makeId() {
    if (crypto?.randomUUID) return crypto.randomUUID().replace(/-/g,'').slice(0,18);
    return 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  function clearSavedName(message) {
    state.error = message;
    playerUI = null;
    state.name = ''; state.rosterId = ''; state.ready = false;
    state.activeEligible = false;
    localStorage.removeItem(KEY_NAME);
    localStorage.removeItem('ikt-a5-roster-id');
    render();
  }

  function rosterClaimRef(rosterId) {
    return db.ref(`roster/${IKT_BUZZER.GAME_CODE}/${rosterId}`);
  }

  async function cancelRosterDisconnect(rosterId) {
    if (!rosterId) return;
    const ref = rosterClaimRef(rosterId);
    await Promise.all([
      ref.child('claimedBy').onDisconnect().cancel(),
      ref.child('claimedAt').onDisconnect().cancel()
    ]);
  }

  async function armNameDisconnect(rosterId) {
    if (!rosterId) return;
    if (ownedRosterClaimId && ownedRosterClaimId !== rosterId) {
      await cancelRosterDisconnect(ownedRosterClaimId);
    }
    const ref = rosterClaimRef(rosterId);
    await ref.child('claimedBy').onDisconnect().set('');
    await ref.child('claimedAt').onDisconnect().remove();
    ownedRosterClaimId = rosterId;
  }

  async function reclaimSavedRosterSelection() {
    if (!state.rosterId || !state.playerId || !state.name) return;
    const rosterId=state.rosterId, playerId=state.playerId;
    const ref=rosterClaimRef(rosterId);
    try {
      const exists=await ref.once('value');
      if (state.rosterId!==rosterId || state.playerId!==playerId) return;
      if (!exists.exists()) {clearSavedName('NAME REMOVED BY HOST — CHOOSE AGAIN');return;}
      for (let attempt=0;attempt<3;attempt++) {
        const outcome=await ref.child('claimedBy').transaction(current=>{
          // A missing local cache does not prove a missing server record.
          if (current===null || current==='' || current===playerId) return playerId;
          return; // server says another device owns the name
        },undefined,false);
        if (state.rosterId!==rosterId || state.playerId!==playerId) return;
        const current=await ref.once('value');
        if (!current.exists()) {clearSavedName('NAME REMOVED BY HOST — CHOOSE AGAIN');return;}
        const claim=current.val()?.claimedBy;
        if(!current.val()?.name) {
          await ref.remove().catch(console.warn);
          clearSavedName('NAME REMOVED BY HOST — CHOOSE AGAIN');return false;
        }
        if (outcome.committed && claim===playerId) {
          await armNameDisconnect(rosterId);
          return true;
        }
        if (claim && claim!==playerId) {
          clearSavedName('NAME TAKEN WHILE DISCONNECTED — CHOOSE AGAIN');return false;
        }
        // Free despite an abort: retry rather than silently leaving it AVAILABLE.
      }
      state.error='COULD NOT RECLAIM NAME — Reload this page';render();
      return false;
    }catch(err){ console.warn('[buzzer] roster reclaim failed',err); }
  }

  let reclaimInFlight = false;
  async function repairRosterClaim() {
    if (!state.name || !state.rosterId || reclaimInFlight || state.quiet) return;
    reclaimInFlight=true;
    const id=state.rosterId, player=state.playerId;
    try {
      const snap=await rosterClaimRef(id).once('value');
      if (state.rosterId!==id || state.playerId!==player) return;
      if (!snap.exists() || !snap.val()?.name) {
        clearSavedName('NAME REMOVED BY HOST — CHOOSE AGAIN');return;
      }
      if (snap.val()?.claimedBy!==player) {
        // Reclaim re-arms onDisconnect only after the ownership changed.
        await reclaimSavedRosterSelection();
        if (!state.name) return;
      }
    } catch(err) {console.warn('[buzzer] roster claim repair',err);}
    finally {reclaimInFlight=false;}
  }

  async function registerPlayer(extra={}) {
    if (!state.playerId || !state.name) return;
    await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`).update({
      name: state.name,
      ready: Boolean(state.ready && !state.paused && !state.needsResync && !state.weakSync && (goodCalibration() || state.reducedAccuracy)),
      sittingOut: Boolean(state.sittingOut),
      weakSync: Boolean(state.weakSync),
      reducedAccuracy: Boolean(state.reducedAccuracy),
      calibrating: Boolean(state.calibrating),
      calibratedAt: state.calibratedAtServerMs,
      online: true,
      paused: Boolean(state.paused),
      bestRttMs: state.calibration?.bestRttMs ?? null,
      rttSpreadMs: state.calibration?.rttSpreadMs ?? null,
      worstKeptRttMs: state.calibration?.worstKeptRttMs ?? null,
      keptRttSpreadMs: state.calibration?.keptRttSpreadMs ?? null,
      offsetSpreadMs: state.calibration?.offsetSpreadMs ?? null,
      wallClockOffsetMs: state.calibration?.wallClockOffsetMs ?? null,
      lastSeenAt: firebase.database.ServerValue.TIMESTAMP,
      ...extra
    });
  }

  function setText(node, text) {
    if (node && node.textContent !== String(text)) node.textContent = String(text);
  }

  function buildPlayerUI() {
    // The selected-player display is created only once, never during a round.
    // No logo or network-loaded media on this screen.
    app.innerHTML = `
      <div class="a5-player-shell">
        <div class="a5-player-top">
          <div><span>PLAYER</span><b id="playerDisplayName"></b></div>
          <div><span>CODE</span><b>BUZZ</b></div>
        </div>
        <main class="a5-player-main">
          <div class="phone-status" id="playerStatus"></div>
          <div class="phone-sub" id="playerSub"></div>
          <button id="buzzerBtn" class="a5-giant-buzzer waiting" disabled>WAITING</button>
          <div class="a5-player-metrics">
            <span>Timing</span><b id="playerTiming"></b>
          </div>
          <div class="a5-row">
            <button class="a5-btn secondary" id="resyncBtn">RESYNC</button>
            <button class="a5-btn ghost" id="changeNameBtn">CHANGE NAME</button>
          </div>
          <div class="a5-row a5-lab-row">
            <button class="a5-btn secondary" id="calibrationLabBtn">CALIBRATION LAB · 20 RUNS</button>
          </div>
          <div class="a5-lab-result" id="playerLabResult" hidden>
            <b id="playerLabHeadline"></b><span id="playerLabDetails"></span>
          </div>
          <div class="a5-error" id="playerError" hidden></div>
        </main>
      </div>`;
    playerUI = {
      name: app.querySelector('#playerDisplayName'),
      status: app.querySelector('#playerStatus'),
      sub: app.querySelector('#playerSub'),
      buzzer: app.querySelector('#buzzerBtn'),
      timing: app.querySelector('#playerTiming'),
      resync: app.querySelector('#resyncBtn'),
      lab: app.querySelector('#calibrationLabBtn'),
      labBox: app.querySelector('#playerLabResult'),
      labHeadline: app.querySelector('#playerLabHeadline'),
      labDetails: app.querySelector('#playerLabDetails'),
      error: app.querySelector('#playerError')
    };
    bindPlayerControls(); // Includes exactly one pointerdown binding.
  }

  // A lost anchor during the countdown must never leave the phone visually live.
  function sitOutAfterVisualClockError(roundId, token, err) {
    if (token !== roundPreparationToken || currentRoundId !== roundId) return;
    console.warn('[buzzer] GO clock unavailable; sitting out this round', err);
    if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
    state.sittingOut = true;
    state.activeEligible = false;
    state.buzzerOpen = false;
    state.buttonOpenedAtServerMs = null;
    render();
  }

  function flipToGo(roundId, token) {
    if (!playerUI || token !== roundPreparationToken || currentRoundId !== roundId) return;
    if (!state.activeEligible || state.paused || state.sittingOut || state.submitted) return;
    try {
      goFlipServerMs = IKT_BUZZER.estimatedServerNow();
    } catch (err) {
      sitOutAfterVisualClockError(roundId, token, err);
      return;
    }
    state.buttonOpenedAtServerMs = goFlipServerMs;
    state.buzzerOpen = true;
    // Critical path: update the existing button first; no screen rebuild.
    const button = playerUI.buzzer;
    button.className = 'a5-giant-buzzer live';
    button.textContent = 'BUZZ!';
    button.disabled = false;
    setText(playerUI.status, 'GO!');
    setText(playerUI.sub, 'Tap now.');
    requestAnimationFrame(() => {
      if (token !== roundPreparationToken || currentRoundId !== roundId) return;
      try {
        // Next frame callback is an estimate, not guaranteed physical paint time.
        goPaintServerMs = IKT_BUZZER.estimatedServerNow();
      } catch (err) {
        sitOutAfterVisualClockError(roundId, token, err);
        return;
      }
      console.info('[buzzer] GO visual diagnostic', {
        roundId, goFlipServerMs, goPaintServerMs,
        estimateOnly: true
      });
    });
  }

  // A5.9.2 player-only opening scheduler: sleep until ~500ms before GO, then
  // use animation frames for the final approach. Never alters the shared clock.
  function scheduleVisualOpen(targetServerMs, roundId, token) {
    let timeout = null, frame = null, cancelled = false;
    const cancel = () => {
      cancelled = true;
      if (timeout !== null) clearTimeout(timeout);
      if (frame !== null) cancelAnimationFrame(frame);
    };
    const onClockError = err => {
      cancel();
      sitOutAfterVisualClockError(roundId, token, err);
    };
    const tick = () => {
      frame = null;
      if (cancelled || token !== roundPreparationToken || currentRoundId !== roundId) return;
      if (!state.activeEligible || state.paused || state.sittingOut) return;
      let now;
      try { now = IKT_BUZZER.estimatedServerNow(); }
      catch (err) { onClockError(err); return; }
      if (now >= targetServerMs) {
        flipToGo(roundId, token);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    const warmUp = () => {
      timeout = null;
      if (!cancelled) frame = requestAnimationFrame(tick);
    };
    let wait;
    try { wait = Math.max(0, targetServerMs - IKT_BUZZER.estimatedServerNow() - 500); }
    catch (err) { onClockError(err); return cancel; }
    timeout = setTimeout(warmUp, wait);
    return cancel;
  }

  function render() {
    if (!state.name) {
      playerUI = null;
      const rosterEntries = Object.entries(state.roster||{});
      app.innerHTML = `
        <div class="a5-player-shell">
          <div class="a5-player-card join">
            <img src="assets/compact_logo.png" class="a5-player-logo" alt="I KNOW THAT!">
            <div class="a5-kicker">PLAYER BUZZER · CODE BUZZ</div>
            <h1>CHOOSE YOUR NAME</h1>
            <div class="a5-name-choice-list">
              ${rosterEntries.length
                ? rosterEntries.map(([id,r])=>`
                    <button class="a5-name-choice ${r.claimedBy ? 'claimed' : ''}"
                      data-roster-id="${esc(id)}"
                      ${r.claimedBy ? 'disabled' : ''}>
                      <b>${esc(r.name||'Player')}</b>
                      <span>${r.claimedBy ? 'IN USE' : 'SELECT'}</span>
                    </button>`).join('')
                : `<div class="a5-empty">Waiting for the Host to add player names…</div>`
              }
            </div>
            <p class="a5-note">Choose your name once. Keep this page open and keep your phone awake while playing.</p>
          </div>
        </div>`;
      bindJoin();
      return;
    }
    if (!playerUI || !app.contains(playerUI.buzzer)) buildPlayerUI();

    let status = 'WAITING FOR HOST';
    let sub = 'Keep this screen open.';
    let klass = 'waiting';
    let label = 'WAITING';
    let disabled = true;

    if (gettingReady && !state.sittingOut) {
      status='GETTING READY';sub='Checking eligibility for this question.';
      klass='locked';label='WAIT';
    } else if (state.sittingOut) {
      status = 'SITTING OUT THIS ROUND';
      sub = 'You will be ready for the next question.';
      klass = 'paused'; label = 'SITTING OUT';
    } else if (state.paused) {
      status = 'BUZZER PAUSED';
      sub = 'KEEP THIS SCREEN OPEN';
      klass = 'paused';
      label = 'PAUSED';
    } else if (state.weakSync) {
      status = 'WEAK SYNC'; sub = 'Reload this page to resync.';
      klass = 'locked'; label = 'WAITING';
    } else if (state.calibrating || state.needsResync) {
      status = 'SYNCING BUZZER';
      sub = 'Calibrating this phone to Firebase server time…';
      klass = 'locked';
      label = 'SYNCING';
    } else if (!state.round) {
      status = state.reducedAccuracy ? 'READY · REDUCED ACCURACY' : 'READY';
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

    setText(playerUI.name, state.name);
    setText(playerUI.status, status);
    setText(playerUI.sub, sub);
    const buttonClass = 'a5-giant-buzzer ' + klass;
    if (playerUI.buzzer.className !== buttonClass) playerUI.buzzer.className = buttonClass;
    setText(playerUI.buzzer, label);
    playerUI.buzzer.disabled = disabled;
    setText(playerUI.timing, state.calibration ? `${state.calibration.bestRttMs.toFixed(1)} ms best RTT` : 'not synced');
    playerUI.resync.disabled = state.calibrating || state.labRunning;
    playerUI.lab.disabled = state.calibrating || state.labRunning || Boolean(state.round);
    setText(playerUI.lab, state.labRunning ? `CALIBRATION LAB ${state.labProgress}/20` : 'CALIBRATION LAB · 20 RUNS');
    playerUI.labBox.hidden = !state.labResult;
    if (state.labResult) {
      setText(playerUI.labHeadline, `OFFSET SPREAD ${state.labResult.offsetSpreadMs.toFixed(1)} ms`);
      setText(playerUI.labDetails, `Std dev ${state.labResult.stdDevOffsetMs.toFixed(1)} ms · Avg best RTT ${state.labResult.avgBestRttMs.toFixed(1)} ms`);
    }
    playerUI.error.hidden = !state.error;
    setText(playerUI.error, state.error || '');
  }

  function bindJoin() {
    document.querySelectorAll('[data-roster-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const rosterId = btn.dataset.rosterId;
        const rosterItem = state.roster?.[rosterId];
        if (!rosterId || !rosterItem || rosterItem.claimedBy) return;

        state.playerId = state.playerId || makeId();

        try {
          const ref = db.ref(`roster/${IKT_BUZZER.GAME_CODE}/${rosterId}`);
          const result = await ref.transaction(current => {
            if (!current || current.claimedBy) return;
            return {
              ...current,
              claimedBy: state.playerId,
              claimedAt: firebase.database.ServerValue.TIMESTAMP
            };
          });

          if (!result.committed) {
            state.error = 'Someone else selected that name first. Choose another.';
            render();
            return;
          }

          state.rosterId = rosterId;
          state.name = rosterItem.name;

          localStorage.setItem(KEY_ID, state.playerId);
          localStorage.setItem('ikt-a5-roster-id', state.rosterId);
          localStorage.setItem(KEY_NAME, state.name);

          // Release the name automatically if the browser disconnects.
          await armNameDisconnect(rosterId);
          await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`)
            .onDisconnect().update({online:false,ready:false});
          render();
          await resync();
        } catch (err) {
          state.error = err.message || String(err);
          render();
        }
      });
    });
  }

  function bindPlayerControls() {
    document.getElementById('resyncBtn')?.addEventListener('click', () => {
      if (state.quiet) { state.sittingOut=true;state.activeEligible=false;state.buzzerOpen=false;render();return; }
      weakFailureCount=0;nextWeakRetryPerf=0;
      if (weakRetryTimer) {clearTimeout(weakRetryTimer);weakRetryTimer=null;}
      resync().catch(console.warn);
    });
    document.getElementById('calibrationLabBtn')?.addEventListener('click', runCalibrationLab);
    document.getElementById('changeNameBtn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (!changeNameConfirmTimer) {
        setText(button, 'TAP AGAIN TO CONFIRM');
        changeNameConfirmTimer = setTimeout(() => {
          changeNameConfirmTimer = null;
          setText(button, 'CHANGE NAME');
        }, 4000);
        return;
      }
      clearTimeout(changeNameConfirmTimer);
      changeNameConfirmTimer = null;
      button.disabled = true;
      setText(button, 'CHANGING NAME…');
      try {
        await cancelRosterDisconnect(state.rosterId);
        await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`).onDisconnect().cancel();
      } catch (err) { console.warn('[buzzer] disconnect cancel failed',err); }
      ownedRosterClaimId=null;
      try { await db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`).remove(); } catch {}

      if (state.rosterId) {
        try {
          const ref = db.ref(`roster/${IKT_BUZZER.GAME_CODE}/${state.rosterId}`);
          await ref.transaction(current => {
            if (!current) return current;
            if (current.claimedBy && current.claimedBy !== state.playerId) return;
            return { ...current, claimedBy:'', claimedAt:null };
          });
        } catch {}
      }

      localStorage.removeItem(KEY_NAME);
      localStorage.removeItem('ikt-a5-roster-id');
      state.name = '';
      state.rosterId = '';
      playerUI = null;
      state.ready = false;
      render();
    });

    const btn = document.getElementById('buzzerBtn');
    if (btn) {
      boundBuzzer = IKT_BUZZER.bindBuzzer(
        btn,
        () => ({
          enabled: state.buzzerOpen && state.activeEligible && !state.sittingOut && !state.paused && !state.needsResync && !state.submitted,
          roundId: state.round?.roundId,
          buzzerOpensAt: state.round?.buzzerOpensAt,
          buttonOpenedAtServerMs: state.buttonOpenedAtServerMs,
          reducedAccuracy: state.reducedAccuracy,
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

  async function resync({force=false, publish=true, background=false}={}) {
    if (!state.name || state.labRunning || state.paused || (state.quiet && !force)) return false;
    if (calibrationInFlight) return calibratePromise || false;
    const old=IKT_BUZZER.getCalibrationDiagnostics();
    const backgroundSafe=Boolean(background && !state.quiet && validLiveAnchor() && old.ageMs < 115000);
    stopIdleCalibration();
    const myRequest=++resyncRequest;
    const cancel=()=>state.paused || state.quiet || myRequest!==resyncRequest;
    calibrationInFlight=true;
    if (backgroundSafe) {
      state.refreshing=true; // Stay READY, don't touch the live timing anchor.
    } else {
      state.refreshing=false;
      state.error='';state.calibrating=true;state.needsResync=true;state.ready=false;
      state.weakSync=false;state.reducedAccuracy=false;
      // Do not replace or discard a good anchor before a candidate passes quality.
      render();
      if (publish && !state.quiet) registerPlayer({ready:false}).catch(console.warn);
    }
    calibratePromise=(async()=>{
      let best=null, accepted=null, reduced=false;
      try {
        const maxAttempts=backgroundSafe ? 2 : 3;
        for(let attempt=0;attempt<maxAttempts;attempt++) {
          if(cancel()) return false;
          const c=await calibrateCandidate(state.playerId,cancel);
          if(cancel()) return false;
          if(!best || c.offsetSpreadMs < best.offsetSpreadMs) best=c;
          if(validCandidate(c)) {accepted=c;break;}
        }
        if(!accepted && best && validCandidate(best,true) &&
            (!backgroundSafe || state.reducedAccuracy)) {
          accepted=best; reduced=true;
        }
        if(cancel()) return false;
        if(accepted) {
          if (backgroundSafe && !state.quiet && !cancel())
            recordRefresh(reduced ? 'accepted-reduced' : 'accepted', accepted);
          IKT_BUZZER.restoreCalibration(accepted);
          state.calibration=IKT_BUZZER.getCalibrationDiagnostics();
          state.calibratedAtServerMs=IKT_BUZZER.estimatedServerNow();
          state.needsResync=false;state.ready=true;state.weakSync=false;
          state.reducedAccuracy=reduced;
          if(reduced) state.error='REDUCED ACCURACY — participation allowed; excluded from accuracy statistics.';
          else if(!backgroundSafe) state.error='';
          weakFailureCount=0;nextWeakRetryPerf=0;
          if(weakRetryTimer){clearTimeout(weakRetryTimer);weakRetryTimer=null;}
          if(publish && !state.quiet) {
            await registerPlayer({ready:true,calibrating:false,weakSync:false,
              reducedAccuracy:reduced,calibratedAt:firebase.database.ServerValue.TIMESTAMP});
          }
          if(!state.quiet) scheduleIdleCalibration();
          return true;
        }
        if(backgroundSafe && validLiveAnchor() && IKT_BUZZER.getCalibrationDiagnostics()?.ageMs<115000) {
          // Keep live anchor/READY. A failed candidate cannot downgrade this phone.
          const ageNow=IKT_BUZZER.getCalibrationDiagnostics()?.ageMs ?? Infinity;
          recordRefresh('rejected', best);
          stopIdleCalibration();
          idleCalibrationTimer=setTimeout(()=>resync({background:true}).catch(console.warn),5000+Math.random()*5000);
          return false;
        }
        // Old anchor is no longer trusted: expose a genuine NOT READY state.
        state.weakSync=true;state.ready=false;state.needsResync=true;
        state.error='WEAK SYNC — timing quality below minimum.';
        if(publish && !state.quiet) await registerPlayer({ready:false,weakSync:true,calibrating:false});
        scheduleWeakRetry();
        return false;
      }catch(err) {
        if(err.message==='CALIBRATION_CANCELLED') {
          if(backgroundSafe) recordRefresh('cancelled');
          return false;
        }
        if(backgroundSafe && validLiveAnchor() && IKT_BUZZER.getCalibrationDiagnostics()?.ageMs<115000) {
          recordRefresh('failed');
          console.warn('[buzzer] background calibration failed', err);
          stopIdleCalibration();
          idleCalibrationTimer=setTimeout(()=>resync({background:true}).catch(console.warn),5000+Math.random()*5000);
          return false;
        }
        state.error=err.message||String(err);
        state.needsResync=true;state.ready=false;
        if(publish && !state.quiet) await registerPlayer({ready:false,calibrating:false});
        scheduleWeakRetry();return false;
      }finally {
        calibrationInFlight=false;state.refreshing=false;state.calibrating=false;
        calibratePromise=null;
        render();
      }
    })();
    return calibratePromise;
  }

  function scheduleNextCalibration() {
    if (cooldownTimer) clearTimeout(cooldownTimer);
    // Reopen READY immediately after the quiet buffer. Do not force a foreground
    // recalibration for a still-valid anchor; only schedule background refresh.
    cooldownTimer=setTimeout(async()=>{
      state.quiet=false;state.sittingOut=false;state.activeEligible=false;
      gettingReady=false;
      if(validLiveAnchor()) {
        state.ready=true;state.needsResync=false;state.calibrating=false;
        render();
        registerPlayer({ready:true,calibrating:false}).catch(console.warn);
        if((IKT_BUZZER.getCalibrationDiagnostics()?.ageMs ?? Infinity)<60000)
          scheduleIdleCalibration();
        else
          idleCalibrationTimer=setTimeout(()=>resync({background:true}).catch(console.warn),
            1000+Math.random()*3000);
      } else {
        resync().catch(console.warn);
      }
    },1000);
  }

  async function runCalibrationLab() {
    if (!state.name || state.labRunning || state.round || state.paused) return;
    state.labRunning = true;
    state.labProgress = 0;
    state.labResult = null;
    state.error = '';
    state.ready = false;
    render();
    await registerPlayer({ ready:false });

    try {
      state.labResult = await IKT_BUZZER.runCalibrationLab(
        state.playerId,
        20,
        (done) => {
          state.labProgress = done;
          render();
        }
      );
      state.calibration = IKT_BUZZER.getCalibrationDiagnostics();
      state.needsResync = false;
      state.ready = true;
      state.calibratedAtServerMs=IKT_BUZZER.estimatedServerNow();
      await registerPlayer({calibratedAt:firebase.database.ServerValue.TIMESTAMP,calibrating:false});
    } catch (err) {
      state.error = err.message || String(err);
      state.needsResync = true;
    } finally {
      state.labRunning = false;
      render();
    }
  }

  async function prepareRound(round) {
    const token=++roundPreparationToken;
    currentRoundId=round.roundId;
    if (cancelOpenTimer) {cancelOpenTimer();cancelOpenTimer=null;}
    if (cooldownTimer) {clearTimeout(cooldownTimer);cooldownTimer=null;}
    state.buzzerOpen=false;state.submitted=false;state.submittedAt=null;
    state.buttonOpenedAtServerMs=null;
    goFlipServerMs=null;goPaintServerMs=null;
    state.round={roundId:round.roundId,roundStartAt:round.roundStartAt,
      readingMs:round.readingMs,buzzerOpensAt:round.buzzerOpensAt};
    state.quiet=true;
    gettingReady=true;
    stopIdleCalibration();
    ++resyncRequest; // stop any calibration before it can write the next sample
    if (roundWatchdog) clearTimeout(roundWatchdog);
    // Install watchdog before any operation that requires a calibrated clock.
    // An uncalibrated / paused phone needs a watchdog too.
    let watchdogDelayMs=70000;
    try {
      if (IKT_BUZZER.isCalibrated())
        watchdogDelayMs=Math.max(0,round.buzzerOpensAt-IKT_BUZZER.estimatedServerNow())+45000;
    } catch (_) { watchdogDelayMs=70000; }
    const watchdogStartPerf=performance.now();
    roundWatchdog=setTimeout(()=>{
      if(currentRoundId!==round.roundId || !state.quiet) return;
      console.warn('[buzzer] round watchdog expired', round.roundId,
        'elapsedMs',performance.now()-watchdogStartPerf);
      state.quiet=false;state.sittingOut=false;state.activeEligible=false;
      gettingReady=false;
      state.round=null;state.buzzerOpen=false;
      abandonedRoundId=round.roundId;
      currentRoundId=null;render();resync().catch(console.warn);
    },watchdogDelayMs);
    // Eligibility was frozen by Host in RTDB when this round began.
    const eligible=Boolean(round.eligiblePlayerIds?.[state.playerId]);
    // The anchor is authoritative for eligibility. A cancelled background
    // candidate must not exclude an otherwise healthy clock.
    state.activeEligible=eligible && !state.paused && validLiveAnchor();
    state.sittingOut=!state.activeEligible;
    gettingReady=false;
    if (state.sittingOut) {render();return;}
    if (IKT_BUZZER.estimatedServerNow()>=round.buzzerOpensAt) {
      state.activeEligible=false;state.sittingOut=true;render();return;
    }
    cancelOpenTimer=scheduleVisualOpen(round.buzzerOpensAt,round.roundId,token);
    render();
  }

  function watchSessionRound(session) {
    if (!session?.roundId || session.roundId === abandonedRoundId ||
        session.roundId === lastSettledRoundId) return;
    if (session.roundId !== abandonedRoundId) abandonedRoundId=null;
    if (currentRoundId === session.roundId && cancelRoundWatch) return;

    if (cancelRoundWatch) { cancelRoundWatch(); cancelRoundWatch = null; }
    if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }

    ++roundPreparationToken;
    state.round = null; state.buzzerOpen=false; state.submitted=false;
    state.activeEligible=false; state.quiet=true; state.sittingOut=false;
    gettingReady=true;
    stopIdleCalibration();
    ++resyncRequest;
    if(roundWatchdog){clearTimeout(roundWatchdog);roundWatchdog=null;}
    currentRoundId = session.roundId;
    render();
    cancelRoundWatch = IKT_BUZZER.watchRound(session.roundId, round => {
      if (round.roundId !== currentRoundId) return;
      if (state.round?.roundId === round.roundId) return;
      prepareRound(round).catch(err => {
        state.error = err.message || String(err);
        render();
      });
    });
  }

  // Sleep/wake detection ONLY: wall clock is never used to rank buzzes.
  setInterval(()=>{
    const wall=Date.now(), perf=performance.now();
    const jumped=Math.abs((wall-lastWallTick)-(perf-lastPerfTick))>2000;
    lastWallTick=wall;lastPerfTick=perf;
    if(!jumped || !state.name) return;
    ++resyncRequest;
    state.needsResync=true;state.ready=false;state.activeEligible=false;
    state.buzzerOpen=false;
    state.sittingOut=Boolean(state.round);
    if(cancelOpenTimer){cancelOpenTimer();cancelOpenTimer=null;}
    if(state.quiet) {
      // An active round remains quiet and ineligible; refresh after settling.
      IKT_BUZZER.clearCalibration();
      render();return;
    }
    IKT_BUZZER.clearCalibration();
    const recover=()=>resync({force:true}).catch(console.warn);
    if(calibratePromise) calibratePromise.finally(recover);
    else recover();
  },1000);

  IKT_BUZZER.watchVisibility({
    onHidden: async () => {
      state.paused = true;
      ++resyncRequest; // invalidate any in-flight calibration before leaving the page
      state.ready = false;
      state.needsResync = true;
      state.buzzerOpen = false;
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
      IKT_BUZZER.clearCalibration();
      render();
      if (!state.quiet) try { await registerPlayer({ paused:true, ready:false }); } catch {}
    },
    onVisible: async () => {
      state.paused = false;
      render();
      // Wake mid-round: calibrate now, remain ineligible until next round.
      state.sittingOut=Boolean(state.round); state.activeEligible=false;
      // Let an invalidated in-flight calibration finish before acquiring a new anchor.
      if (calibratePromise) await calibratePromise.catch(() => {});
      await resync({force:true,publish:!state.quiet});
      state.sittingOut=Boolean(state.round);render();
    }
  });

  window.addEventListener('ikt-buzz-error', evt => {
    state.submitted = false;
    state.error = evt.detail?.message || String(evt.detail || 'Buzz failed.');
    render();
  });

  db.ref('.info/connected').on('value', snap=>{
    if (!snap.val() || !state.playerId || !state.name) return;
    const serial=++reconnectSerial;
    const playerRef=db.ref(`players/${IKT_BUZZER.GAME_CODE}/${state.playerId}`);
    playerRef.onDisconnect().update({online:false,ready:false}).catch(console.warn);
    reclaimSavedRosterSelection().then(()=>{
      if (serial!==reconnectSerial) return;
      if(state.name && !state.quiet) registerPlayer().catch(console.warn);
    });
  });

  db.ref(`roster/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    state.roster = snap.val() || {};

    // Never invalidate a saved name based solely on a transient/empty local
    // roster snapshot; reclaimSavedRosterSelection reads its actual RTDB node.
    render();
    // Reclaim is performed on actual RTDB connection/reconnection.
  });

  db.ref(`sessions/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    const session = snap.val();

    if (!session) {
      if(roundWatchdog){clearTimeout(roundWatchdog);roundWatchdog=null;}
      state.quiet=false; state.sittingOut=false; state.activeEligible=false;
      gettingReady=false;
      abandonedRoundId=null;
      if (cancelRoundWatch) { cancelRoundWatch(); cancelRoundWatch = null; }
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
      state.round = null;
      state.buzzerOpen = false;
      currentRoundId = null;
      render();
      return;
    }

    if (session.status === 'settled') {
      lastSettledRoundId=session.roundId;
      abandonedRoundId=null;
      const wasQuiet=state.quiet;
      if(roundWatchdog){clearTimeout(roundWatchdog);roundWatchdog=null;}
      if (cancelRoundWatch) { cancelRoundWatch(); cancelRoundWatch = null; }
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
      state.round = null;
      state.buzzerOpen = false;
      currentRoundId = null;
      state.activeEligible=false; gettingReady=false;
      if (wasQuiet) scheduleNextCalibration();
      render();
      return;
    }

    watchSessionRound(session);
  });

  setInterval(() => {
    if (!state.name || state.quiet || calibrationInFlight || state.labRunning || state.paused) return;
    if (!(goodCalibration() || (state.reducedAccuracy && IKT_BUZZER.getCalibrationDiagnostics()?.ageMs<=MAX_SYNC_AGE_MS))) {
      if (!state.weakSync && performance.now()>=nextWeakRetryPerf) resync().catch(console.warn);
      return;
    }
    repairRosterClaim().then(()=>{if(state.name && !state.quiet) return registerPlayer();}).catch(console.warn);
  }, 15000);

  render();
  if (state.name && !state.paused) resync();
})();
