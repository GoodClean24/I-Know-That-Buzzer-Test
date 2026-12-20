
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
    diagnostics: [],
    starting: false,
    eligibility: [],
    override: null,
    closeFailed: false
  };

  let cancelOpenTimer = null;
  let cancelRoundWatch = null;
  let activeSettlement = null;
  let resultPromiseRound = null;
  const READY_AGE_MS = 120000;
  const MAX_OFFSET_SPREAD_MS = 30;
  const MAX_KEPT_RTT_MS = 150;
  let hostCalibrationSerial = 0;
  let paintTimer = null;
  let lastPaintAt = 0;

  function esc(s='') {
    return String(s).replace(/[&<>"']/g, c => ({
      '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;'
    })[c]);
  }

  function playerUrl() {
    const base = location.href.split('?')[0].split('#')[0];
    return base.replace(/index\.html$/,'') + 'player.html';
  }

  function isPlayerOnline(p) {
    if (!p || p.online === false) return false;
    const now = state.calibrated && IKT_BUZZER.isCalibrated()
      ? IKT_BUZZER.estimatedServerNow() : NaN;
    return Number.isFinite(now) && Number.isFinite(Number(p.lastSeenAt)) &&
      now - Number(p.lastSeenAt) >= -5000 && now - Number(p.lastSeenAt) < READY_AGE_MS;
  }

  function playerEligibility(p) {
    if (!isPlayerOnline(p) || !p.name || p.paused || p.sittingOut || p.weakSync || p.calibrating || !p.ready) return false;
    if (!Number.isFinite(Number(p.calibratedAt)) || IKT_BUZZER.estimatedServerNow() - Number(p.calibratedAt) > READY_AGE_MS) return false;
    if (!Number.isFinite(Number(p.offsetSpreadMs)) ||
        p.offsetSpreadMs > (p.reducedAccuracy ? 60 : MAX_OFFSET_SPREAD_MS)) return false;
    if (!p.reducedAccuracy &&
        (!Number.isFinite(Number(p.worstKeptRttMs)) || p.worstKeptRttMs > MAX_KEPT_RTT_MS)) return false;
    return true;
  }

  function getEligiblePlayers() {
    return Object.entries(state.players || {}).filter(([id,p]) => playerEligibility(p));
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

  function paint() {
    const players = Object.values(state.players || {}).filter(isPlayerOnline).sort((a,b) =>
      String(a.name||'').localeCompare(String(b.name||''))
    );

    const round = state.round;
    const result = state.result;
    const openIn = round && !round.open && state.calibrated && IKT_BUZZER.isCalibrated()
      ? Math.max(0, round.buzzerOpensAt - IKT_BUZZER.estimatedServerNow())
      : 0;

    const html = `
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
            <div class="a5-section-title">CONNECTED PLAYERS · ${players.length} · READY ${getEligiblePlayers().length}</div>
            <button class="a5-btn secondary" id="clearOffline">CLEAR OFFLINE</button>
            <div class="a5-player-list">
              ${players.length ? players.map(p => `
                <div class="a5-player-row">
                  <span class="dot ${p.ready?'ready':p.paused?'paused':''}"></span>
                  <b>${esc(p.name || 'Player')}</b>
                  <span>${p.paused ? 'PAUSED' : p.weakSync ? 'WEAK SYNC' : playerEligibility(p) ? `${p.reducedAccuracy?'REDUCED ACCURACY':'READY'} · ${Math.round(p.bestRttMs||0)}ms` : p.sittingOut ? 'SITTING OUT' : 'NOT READY'}</span>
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
              ${(!state.calibrated || state.settling || state.starting || getEligiblePlayers().length===0 || getEligiblePlayers().length < Object.values(state.players||{}).filter(isPlayerOnline).length)?'disabled':''}>
              ${round && !result ? 'START NEW ROUND' : 'START ROUND'}
            </button>

            <button class="a5-btn secondary" id="endRound" ${(!round || result)?'disabled':''}>END ROUND</button>
            <button class="a5-btn secondary" id="startAnyway" ${(!state.calibrated || state.settling || state.starting || getEligiblePlayers().length===0)?'disabled':''}>START WITH READY PLAYERS (${getEligiblePlayers().length})</button>
            ${round ? `
              <div class="a5-round-meta">
                <span>Round</span><b>${esc(round.roundId.slice(-6).toUpperCase())}</b>
                <span>Opens at</span><b>${Math.round(round.buzzerOpensAt)}</b>
              </div>` : ''}
          </section>

          <section class="a5-card result-card">
            <div class="a5-section-title">RESULT</div><button class="a5-btn secondary" id="exportRaces">EXPORT RACE CSV</button>
            ${!result ? `
              <div class="a5-empty">${state.settling ? 'Waiting 700 ms for competing buzzes…' : 'No result yet.'}</div>
            ` : result.winner ? `
              <div class="winner-name">${esc(result.winnerName || result.winner)}</div>
              <div class="winner-sub">BUZZED FIRST ${result.order?.find(b => b.playerId === result.winner)?.calibration?.reducedAccuracy ? '· REDUCED ACCURACY' : ''}</div>
              ${diagnosticsHtml(result)}
              ${overrideHtml(result)}
            ` : result.tied?.length ? `
              <div class="tie-title">TIE</div>
              <div class="winner-sub">${result.tied.map(x=>esc(x.playerName||x.playerId)).join(' · ')}</div>
              <div class="a5-note">Within the locked 75 ms tie band. Run another round for the tie-break.</div>
              ${diagnosticsHtml(result)}
            ` : `<div class="a5-empty">No valid buzzes.</div>`}
          </section>

          ${state.error ? `<section class="a5-error">${esc(state.error)}${state.closeFailed ? '<button class="a5-btn" id="retryClose">RETRY CLOSE ROUND</button>' : ''}</section>` : ''}
        </main>
      </div>
    `;

    const template = document.createElement('div');
    template.innerHTML = html;
    if (!app.firstElementChild) {
      app.innerHTML = html;
    } else {
      // Update only dynamic areas. Roster input and control buttons stay mounted.
      const regions = [
        '.a5-big-status', '.a5-metrics', '.players-card .a5-section-title', '.a5-player-list', '.a5-roster-list',
        '.round-status', '.a5-round-meta', '.result-card', '.a5-error'
      ];
      for (const selector of regions) {
        const existing = app.querySelector(selector);
        const incoming = template.querySelector(selector);
        if (existing && incoming && existing.outerHTML !== incoming.outerHTML) existing.replaceWith(incoming);
        else if (existing && !incoming) existing.remove();
        else if (!existing && incoming) {
          const card = selector === '.a5-error' ? app.querySelector('.a5-host-grid') :
            selector === '.a5-metrics' ? app.querySelector('.a5-card:has(#calibrateHost)') :
            selector === '.a5-round-meta' ? app.querySelector('.round-card') : null;
          if (card) card.appendChild(incoming);
        }
      }
      // Preserve settled state and insert dynamic regions only into the right card.
      const start = app.querySelector('#startRound');
      const updated = template.querySelector('#startRound');
      if (start && updated) { start.disabled = updated.disabled; start.textContent = updated.textContent; }
      const startAnyway = app.querySelector('#startAnyway');
      const updatedAnyway = template.querySelector('#startAnyway');
      if (startAnyway && updatedAnyway) {
        startAnyway.disabled=updatedAnyway.disabled;
        startAnyway.textContent=updatedAnyway.textContent;
      }
      for (const id of ['endRound','clearOffline']) {
        const oldBtn=app.querySelector('#'+id), newBtn=template.querySelector('#'+id);
        if (oldBtn && newBtn) oldBtn.disabled=newBtn.disabled;
      }
      const calibrate = app.querySelector('#calibrateHost');
      const updatedCalibration = template.querySelector('#calibrateHost');
      if (calibrate && updatedCalibration) { calibrate.disabled = updatedCalibration.disabled; calibrate.textContent = updatedCalibration.textContent; }
    }
    lastPaintAt = performance.now();
  }

  function render(immediate=false) {
    if (immediate) {
      if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
      paint();
      return;
    }
    if (paintTimer) return;
    paintTimer = setTimeout(() => { paintTimer = null; paint(); }, Math.max(0, 250 - (performance.now() - lastPaintAt)));
  }

  function diagnosticsHtml(result) {
    if (!result?.order?.length || !state.round) return '';
    const first = result.order[0];
    return `<div class="diag-table">
      <div class="diag-head"><span>Player</span><span>After Open</span><span>Behind 1st</span><span>Server Receive</span></div>
      ${result.order.map(b => `
        <div class="diag-row">
          <b>${esc(b.playerName || b.playerId)}${b.calibration?.reducedAccuracy ? ' · REDUCED ACCURACY' : ''}</b>
          <span>+${(Number(b.tapServerMs)-state.round.buzzerOpensAt).toFixed(1)} ms</span>
          <span>+${(Number(b.tapServerMs)-Number(first.tapServerMs)).toFixed(1)} ms</span>
          <span>${b.receivedAt ? Math.round(Number(b.receivedAt)-Number(first.receivedAt||b.receivedAt))+' ms' : '—'}</span>
        </div>`).join('')}
    </div>`;
  }

  function overrideHtml(result) {
    if (!result?.order?.length) return '';
    const fastest = [...result.order].sort((a,b) => Number(a.tapServerMs) - Number(b.tapServerMs));
    return `<div class="a5-override"><div class="a5-section-title">HOST WINNER OVERRIDE · TOP 3</div>
      ${fastest.slice(0,3).map(b => `<button class="a5-btn secondary" data-override-player="${esc(b.playerId)}">${esc(b.playerName||b.playerId)} · +${(Number(b.tapServerMs)-Number(fastest[0].tapServerMs)).toFixed(1)}ms</button>`).join('')}
      ${state.override ? `<p>HOST PICK: ${esc(state.override.playerName)}</p>` : ''}
    </div>`;
  }

  app.addEventListener('click', async e => {
    const target = e.target.closest('button');
    if (!target || target.disabled) return;
    if (target.id === 'copyPlayer') {
      try { await navigator.clipboard.writeText(playerUrl()); }
      catch { const range=document.createRange(); range.selectNodeContents(document.getElementById('playerUrl')); const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(range); }
    } else if (target.id === 'openPlayer') {
      window.open(playerUrl(), '_blank', 'noopener');
    } else if (target.id === 'calibrateHost') {
      calibrateHost();
    } else if (target.id === 'endRound') {
      if (cancelOpenTimer) {cancelOpenTimer();cancelOpenTimer=null;}
      if (activeSettlement) activeSettlement.endRound();
    } else if (target.id === 'clearOffline') {
      clearOfflinePlayers();
    } else if (target.id === 'retryClose') {
      if(state.round && state.result) closeRoundWithRetries(state.round.roundId,state.result);
    } else if (target.id === 'startRound') {
      startRound(false);
    } else if (target.id === 'startAnyway') {
      startRound(true);
    } else if (target.id === 'addRosterName') {
      addRosterName();
    } else if (target.dataset.removeRoster) {
      removeRosterName(target.dataset.removeRoster);
    } else if (target.dataset.overridePlayer) {
      setHostOverride(target.dataset.overridePlayer);
    } else if (target.id === 'exportRaces') {
      exportRaceCsv();
    }
  });
  app.addEventListener('keydown', e => {
    if (e.target.id === 'rosterNameInput' && e.key === 'Enter') addRosterName();
  });

  async function clearOfflinePlayers() {
    if (!state.calibrated || !IKT_BUZZER.isCalibrated()) {
      state.error='HOST CLOCK MUST BE CALIBRATED BEFORE CLEAR OFFLINE';render(true);return;
    }
    try {
      const updates={};
      for (const [id,p] of Object.entries(state.players)) if (!isPlayerOnline(p)) updates[`players/${IKT_BUZZER.GAME_CODE}/${id}`]=null;
      if (Object.keys(updates).length) await db.ref().update(updates);
    } catch(err) { state.error=String(err.message||err); render(true); }
  }

  async function setHostOverride(playerId) {
    if (!state.result || !state.round) return;
    const top = [...state.result.order].sort((a,b) => Number(a.tapServerMs)-Number(b.tapServerMs)).slice(0,3);
    const target = top.find(p => p.playerId === playerId);
    if (!target) return;
    try {
      await IKT_BUZZER.overrideWinner(state.round.roundId, target.playerId, target.playerName, state.result);
      state.override = { playerId: target.playerId, playerName: target.playerName };
      render(true);
    } catch(err) {state.error=String(err.message||err); render(true);}
  }

  async function exportRaceCsv() {
    const logs = await IKT_BUZZER.getRaceLogs();
    const columns = ['rowType','roundId','eligibleCount','roundStartAt','buzzerOpensAt','ignoredIneligibleCount','closeContenders','hashOrder','videoFirstPlayer','videoGapMs','playerId','playerName','tapServerMs','deltaFromOpenMs','bestRttMs','rttSpreadMs','offsetSpreadMs','calibrationAgeMs','closeRace','autoWinner','overrideWinner','receivedAt','settlementAt','buttonOpenedAtServerMs','buttonOpenDeltaMs','phoneBuzzerOpensAt','hostPhoneOpenDifferenceMs','reducedAccuracy','excludeFromAccuracyStats'];
    const lines=[columns.join(',')];
    const csv=v => '"'+String(v??'').replace(/"/g,'""')+'"';
    for (const [roundId,log] of Object.entries(logs)) {
      const result=log.automaticResult||log.result||{};
      const base={rowType:'ROUND',roundId,eligibleCount:log.eligibleCount||result.eligibleCount||0,
        roundStartAt:log.roundStartAt,buzzerOpensAt:log.buzzerOpensAt,
        ignoredIneligibleCount:result.ignoredIneligibleCount??log.ignoredIneligibleCount??0,
        closeContenders:(result.closeContenders||[]).map(x=>x.playerName||x.playerId).join('|'),
        hashOrder:(result.closeContenders||[]).map(x=>`${x.playerId}:${x.tieBreakHash}`).join('|'),
        autoWinner:result.winner,overrideWinner:log.overrideResult?.playerId,
        closeRace:result.closeRace};
      lines.push(columns.map(k=>csv(base[k])).join(','));
      for (const b of result.order||[]) {
        const row={...base,rowType:'BUZZ',playerId:b.playerId,playerName:b.playerName,tapServerMs:b.tapServerMs,
          deltaFromOpenMs:b.deltaFromOpenMs,bestRttMs:b.calibration?.bestRttMs,rttSpreadMs:b.calibration?.rttSpreadMs,
          offsetSpreadMs:b.calibration?.offsetSpreadMs,calibrationAgeMs:b.calibration?.ageMs,
          closeRace:result.closeRace,autoWinner:result.winner,overrideWinner:log.overrideResult?.playerId,
          receivedAt:b.receivedAt,settlementAt:log.loggedAt,buttonOpenedAtServerMs:b.buttonOpenedAtServerMs,buttonOpenDeltaMs:b.buttonOpenDeltaMs,
          phoneBuzzerOpensAt:b.buzzerOpensAt,hostPhoneOpenDifferenceMs:(Number(b.buzzerOpensAt)-Number(log.buzzerOpensAt)),
          reducedAccuracy:Boolean(b.calibration?.reducedAccuracy),
          excludeFromAccuracyStats:Boolean(b.calibration?.reducedAccuracy)};
        lines.push(columns.map(k=>csv(row[k])).join(','));
      }
    }
    const blob=new Blob([lines.join('\n')],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url;
    a.download='IKT-BUZZ-A5-9-race-logs.csv'; document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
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

  async function calibrateHost({invalidate=false}={}) {
    if(state.calibrating)return false;
    const serial=++hostCalibrationSerial;
    state.error='';state.calibrating=true;
    // Background refresh leaves the established anchor active until atomic swap.
    if(invalidate) {
      IKT_BUZZER.clearCalibration();
      state.calibrated=false;
    }
    render();
    try {
      state.calibration=await IKT_BUZZER.calibrate('host');
      state.calibrated=true;
      return true;
    }catch(err){state.error=err.message||String(err);return false;}
    finally{if(serial===hostCalibrationSerial){
      state.calibrating=false;render();
      if (hostWentHidden && !document.hidden) {
        hostWentHidden=false;
        IKT_BUZZER.clearCalibration();
        setTimeout(()=>calibrateHost({invalidate:true}),0);
      }
    }}
  }

  async function ensureFreshHostClock() {
    if(state.calibrating) {
      if (state.calibrated && IKT_BUZZER.isCalibrated()) return true;
      state.error='HOST CLOCK SYNCING — TRY AGAIN';render(true);return false;
    }
    const c=IKT_BUZZER.getCalibrationDiagnostics();
    if(!state.calibrated || !c || !IKT_BUZZER.isCalibrated()) return await calibrateHost();
    // A valid anchor permits START immediately. Refresh Host clock separately;
    // the RTDB-stamped roundStartAt, not this anchor, determines opening.
    if(c.ageMs>60000 && !state.calibrating) calibrateHost().catch(console.warn);
    return true;
  }

  async function closeRoundWithRetries(roundId,result) {
    let error=null;
    for(let attempt=0;attempt<3;attempt++) {
      if (resultPromiseRound!==roundId) return false; // superseded round is not an error
      try {
        await IKT_BUZZER.closeRound(roundId,result);
        state.closeFailed=false;
        state.error='';render(true);return true;
      }catch(err){
        if(resultPromiseRound!==roundId || err.message==='Cannot settle stale round') return false;
        error=err;await new Promise(resolve=>setTimeout(resolve,300*(2**attempt)));
      }
    }
    if(resultPromiseRound!==roundId) return false;
    state.closeFailed=true;
    state.error='FAILED TO CLOSE ROUND — RETRY CLOSE ROUND: '+(error?.message||error);
    render(true);return false;
  }

  async function startRound(force=false) {
    if (state.calibrating && !state.calibrated){state.error='HOST CLOCK SYNCING — TRY AGAIN';render(true);return;}
    if (state.starting || state.settling) return;
    state.starting=true;
    try {
      if(!(await ensureFreshHostClock())) {state.starting=false;render(true);return;}
    } catch(err) {state.error=err.message||String(err);state.starting=false;render(true);return;}
    const eligibleEntries = getEligiblePlayers();
    if (!eligibleEntries.length) { state.starting=false;state.error = 'No calibrated players are ready.'; render(true); return; }
    if (!force && eligibleEntries.length < Object.values(state.players).filter(isPlayerOnline).length) {
      state.starting=false;state.error = 'Not all connected players are ready. Use START WITH READY PLAYERS to continue.';
      render(true); return;
    }
    state.eligibility = eligibleEntries.map(([id]) => id);
    state.override = null;

    state.error = '';
    state.closeFailed=false;
    state.result = null;
    state.settling = false;

    try {
      // Explicitly tear down every previous round resource before creating a new one.
      if (cancelOpenTimer) { cancelOpenTimer(); cancelOpenTimer = null; }
      if (cancelRoundWatch) { cancelRoundWatch(); cancelRoundWatch = null; }
      if (activeSettlement) { activeSettlement.cancel('new-round-started'); activeSettlement = null; }

      const created = await IKT_BUZZER.createRound('host', state.eligibility);
      resultPromiseRound = created.roundId;

      let initialized = false;
      // Attach only after Firebase acknowledged createRound(); ignore local speculative timestamp.
      cancelRoundWatch = IKT_BUZZER.watchRound(created.roundId, round => {
        if (resultPromiseRound !== created.roundId) return;
        if (initialized) return;
        initialized = true;
        db.ref(`rounds/${IKT_BUZZER.GAME_CODE}/${created.roundId}`).once('value').then(snap=>{
          const confirmed=Number(snap.val()?.roundStartAt);
          if (Number.isFinite(confirmed) && Math.abs(confirmed-round.roundStartAt)>2) {
            console.warn('[buzzer] WATCH/READ ROUND TIMESTAMP MISMATCH',round.roundStartAt,confirmed);
            state.error='ROUND TIMESTAMP MISMATCH — do not trust this test'; render(true);
          }
        }).catch(console.warn);
        db.ref(`raceLogs/${IKT_BUZZER.GAME_CODE}/${created.roundId}`).update({
          roundId:created.roundId, eligibleCount:state.eligibility.length,
          eligiblePlayerIds:state.eligibility.reduce((o,id)=>(o[id]=true,o),{}),
          roundStartAt:round.roundStartAt,buzzerOpensAt:round.buzzerOpensAt,
          startedAt:firebase.database.ServerValue.TIMESTAMP
        }).catch(console.warn);

        // round.buzzerOpensAt is derived from RTDB server-stamped roundStartAt.
        state.round = { ...round, open: false };
        render();

        cancelOpenTimer = IKT_BUZZER.enableAt(round.buzzerOpensAt, async () => {
          if (!state.round || state.round.roundId !== created.roundId) return;
          state.round.open = true;
          render();
          try { await IKT_BUZZER.markRoundOpen(created.roundId); } catch (e) { console.warn(e); }
        });

        activeSettlement = IKT_BUZZER.settleRound(created.roundId, round.buzzerOpensAt, {
          eligiblePlayerIds: state.eligibility,
          onFirstBuzz: () => {
            if (resultPromiseRound !== created.roundId) return;
            state.settling = true;
            render();
          }
        });

        activeSettlement.promise.then(async result => {
          if (resultPromiseRound !== created.roundId || result.cancelled) return;
          result.eligibleCount=state.eligibility.length;
          if (cancelOpenTimer) {cancelOpenTimer();cancelOpenTimer=null;}
          state.result = result;
          state.settling = false;
          render();
          await closeRoundWithRetries(created.roundId,result);
        }).catch(err => {
          state.error = err.message || String(err);
          state.settling = false;
          render();
        });
      });

    } catch (err) {
      state.error = err.message || String(err);
      render(true);
    } finally { state.starting = false; render(true); }
  }

  db.ref(`players/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    state.players = snap.val() || {};
    render();
  });

  db.ref(`roster/${IKT_BUZZER.GAME_CODE}`).on('value', snap => {
    state.roster = snap.val() || {};
    render();
  });

  // A5.9 10-minute readiness test: browser console can export this array.
  const readinessLog=[];
  window.IKT_A59_READY_LOG=readinessLog;
  setInterval(()=>{
    const connected=Object.values(state.players||{}).filter(isPlayerOnline).length;
    const ready=getEligiblePlayers().length;
    const startEnabled=Boolean(state.calibrated && !state.settling && !state.starting &&
      ready>0 && ready===connected);
    const row={at:new Date().toISOString(),connected,ready,startEnabled,
      refreshOutcomes:Object.fromEntries(Object.entries(state.players||{}).filter(([_,p])=>isPlayerOnline(p))
        .map(([id,p])=>[id,p.lastRefreshOutcome||null]))};
    readinessLog.push(row);
    // Cap samples to 15 minutes at 1Hz to limit browser memory growth.
    if(readinessLog.length>900)readinessLog.shift();
    console.debug('[buzzer] READY 1s',ready,'/',connected,'START',startEnabled);
  },1000);
  setInterval(()=>{ if(state.round && !state.round.open && !state.result) render(); },250);
  setInterval(()=>{
    if(!document.hidden && !state.calibrating && (!state.round || state.result)) calibrateHost();
  },120000);
  let hostWentHidden=false;
  let lastWallTick=Date.now(),lastPerfTick=performance.now();
  setInterval(()=>{
    const wall=Date.now(),perf=performance.now();
    const jump=Math.abs((wall-lastWallTick)-(perf-lastPerfTick))>2000;
    lastWallTick=wall;lastPerfTick=perf;
    if(jump) {
      hostWentHidden=true;
      IKT_BUZZER.clearCalibration();
      state.calibrated=false;
      if(!state.calibrating && !document.hidden){
        hostWentHidden=false;
        calibrateHost({invalidate:true});
      } else render(true);
    }
  },1000);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){hostWentHidden=true;return;}
    if(hostWentHidden && !state.calibrating){
      hostWentHidden=false;IKT_BUZZER.clearCalibration();
      calibrateHost({invalidate:true});
    }
  });

  // A5 intentionally calibrates as soon as Host loads.
  render();
  calibrateHost();
})();
