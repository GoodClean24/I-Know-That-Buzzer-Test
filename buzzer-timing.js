/**
 * I KNOW THAT! — Buzzer Timing Layer (A5.3)
 *
 * Timing corrections only. Existing trivia Firestore game remains separate.
 *
 * A5.3 changes:
 * - round opening anchored to RTDB ServerValue.TIMESTAMP, not Host clock estimate
 * - early taps are diagnostics, never silently rejected
 * - close-race winner uses deterministic hash(roundId + playerId), not network arrival
 * - per-buzz calibration diagnostics are logged
 * - cancellable settlement prevents stale-round listeners/timers
 * - 20-run calibration lab measures real offset spread
 */
(() => {
  'use strict';

  const GAME_CODE = 'BUZZ';
  const PROVISIONAL_TIE_BAND_MS = 75;
  const SETTLEMENT_MS = 700;
  const READING_MS = 5000;
  const CALIBRATION_SAMPLES = 7;
  const CALIBRATION_KEEP = 3;
  const SCHEDULE_RECHECK_THRESHOLD_MS = 2;
  const AUTO_CLOSE_AFTER_OPEN_MS = 20000;

  let db = null;
  let anchor = null;

  function requireDb() {
    if (!db) db = firebase.database();
    return db;
  }

  async function calibrationSample(playerId, seq) {
    const safePlayer = String(playerId).replace(/[.#$[\]/]/g, '_');
    const ref = requireDb().ref(`calibration/${GAME_CODE}/${safePlayer}/${seq}`);

    const p0 = performance.now();
    await ref.set(firebase.database.ServerValue.TIMESTAMP);
    const p1 = performance.now();

    // Readback is intentionally outside the RTT window.
    const snap = await ref.once('value');
    const serverStamp = Number(snap.val());
    ref.remove().catch(() => {});

    if (!Number.isFinite(serverStamp)) {
      throw new Error('Calibration server timestamp was not numeric.');
    }

    const rtt = p1 - p0;
    const estimatedServerAtP1 = serverStamp + rtt / 2;
    const impliedPerfOffset = estimatedServerAtP1 - p1;

    return {
      perfMs: p1,
      serverMs: estimatedServerAtP1,
      rtt,
      impliedPerfOffset
    };
  }

  async function calibrate(playerId, shouldCancel = () => false, {commit=true} = {}) {
    const results = [];

    for (let i = 0; i < CALIBRATION_SAMPLES; i++) {
      if (shouldCancel()) throw new Error("CALIBRATION_CANCELLED");
      try {
        const sample = await calibrationSample(playerId, i);
        if (shouldCancel()) throw new Error("CALIBRATION_CANCELLED");
        results.push(sample);
      } catch (err) {
        if (err.message === 'CALIBRATION_CANCELLED') throw err;
        console.warn('[buzzer] calibration sample failed', err);
      }
    }

    if (!results.length) {
      throw new Error('Calibration failed. Check network/RTDB config.');
    }

    results.sort((a, b) => a.rtt - b.rtt);
    const kept = results.slice(0, Math.min(CALIBRATION_KEEP, results.length));

    const avgOffset = kept.reduce((sum, r) => sum + r.impliedPerfOffset, 0) / kept.length;
    const refPerf = kept[0].perfMs;
    const nowPerf = performance.now();
    const serverAtNowPerf = (refPerf + avgOffset) + (nowPerf - refPerf);

    const allRtts = results.map(r => r.rtt);
    const keptRtts = kept.map(r => r.rtt);
    const keptOffsets = kept.map(r => r.impliedPerfOffset);

    const candidate = {
      perfMs: nowPerf,
      serverMs: serverAtNowPerf,
      bestRttMs: Math.min(...allRtts),
      worstKeptRttMs: Math.max(...keptRtts),
      rttSpreadMs: Math.max(...allRtts) - Math.min(...allRtts),
      keptRttSpreadMs: Math.max(...keptRtts) - Math.min(...keptRtts),
      offsetSpreadMs: Math.max(...keptOffsets) - Math.min(...keptOffsets),
      perfClockOffsetMs: serverAtNowPerf - nowPerf,    // monotonic server<->perf mapping offset
      wallClockOffsetMs: serverAtNowPerf - Date.now(), // diagnostic only
      calibratedAtPerfMs: nowPerf,
      calibratedAtWallMs: Date.now(),                 // audit only
      sampleCount: results.length,
      keptCount: kept.length
    };

    console.log(
      `[buzzer] calibrated ${kept.length}/${results.length}; ` +
      `best RTT ${candidate.bestRttMs.toFixed(1)}ms; ` +
      `RTT spread ${candidate.rttSpreadMs.toFixed(1)}ms; ` +
      `offset spread ${candidate.offsetSpreadMs.toFixed(1)}ms`
    );

    if (shouldCancel()) throw new Error("CALIBRATION_CANCELLED");
    if (commit) anchor = candidate;
    return {...candidate, ageMs:0};
  }

  function clearCalibration() { anchor = null; }
  function restoreCalibration(saved) {
    if (!saved || !Number.isFinite(saved.perfMs) || !Number.isFinite(saved.serverMs))
      throw new Error('Cannot restore an invalid calibration anchor.');
    anchor = { ...saved };
    return getCalibrationDiagnostics();
  }
  function isCalibrated() { return Boolean(anchor); }

  function estimatedServerNow() {
    if (!anchor) throw new Error('Buzzer clock is not calibrated.');
    return anchor.serverMs + (performance.now() - anchor.perfMs);
  }

  function getCalibrationDiagnostics() {
    if (!anchor) return null;
    return {
      ...anchor,
      ageMs: Math.max(0, performance.now() - anchor.calibratedAtPerfMs)
    };
  }

  function enableAt(targetServerMs, onOpen) {
    let cancelled = false;
    let timer = null;

    const check = () => {
      if (cancelled) return;
      const remaining = targetServerMs - estimatedServerNow();

      if (remaining > SCHEDULE_RECHECK_THRESHOLD_MS) {
        timer = setTimeout(check, Math.max(1, remaining));
        return;
      }

      if (estimatedServerNow() + 0.01 < targetServerMs) {
        timer = setTimeout(check, 1);
        return;
      }

      onOpen();
    };

    check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }

  async function submitBuzz({ playerId, playerName, roundId, buzzerOpensAt, tapServerMs, buttonOpenedAtServerMs, reducedAccuracy=false }) {
    if (!roundId) throw new Error('No active round.');

    const calibration = getCalibrationDiagnostics();
    if (!calibration) throw new Error('Buzzer clock is not calibrated.');

    const deltaFromOpenMs = tapServerMs - buzzerOpensAt;

    // Diagnostic only. The button itself is disabled until the local open timer fires.
    // Negative values are preserved so calibration/anchoring problems remain visible.
    if (deltaFromOpenMs < 0) {
      console.warn(
        `[buzzer] diagnostic: ${playerName || playerId} recorded ` +
        `${Math.abs(deltaFromOpenMs).toFixed(1)}ms before authoritative open`
      );
    }

    const ref = requireDb().ref(`buzzes/${GAME_CODE}/${roundId}`).push();
    await ref.set({
      playerId,
      playerName,
      roundId,
      tapServerMs,
      buzzerOpensAt,
      deltaFromOpenMs,
      buttonOpenedAtServerMs: buttonOpenedAtServerMs ?? null,
      buttonOpenDeltaMs: Number.isFinite(buttonOpenedAtServerMs) ? buttonOpenedAtServerMs - buzzerOpensAt : null,
      calibration: {
        perfClockOffsetMs: calibration.perfClockOffsetMs,
        wallClockOffsetMs: calibration.wallClockOffsetMs,
        bestRttMs: calibration.bestRttMs,
        worstKeptRttMs: calibration.worstKeptRttMs,
        rttSpreadMs: calibration.rttSpreadMs,
        keptRttSpreadMs: calibration.keptRttSpreadMs,
        offsetSpreadMs: calibration.offsetSpreadMs,
        ageMs: calibration.ageMs,
        sampleCount: calibration.sampleCount,
        keptCount: calibration.keptCount,
        reducedAccuracy: Boolean(reducedAccuracy)
      },
      receivedAt: firebase.database.ServerValue.TIMESTAMP
    });

    return ref.key;
  }

  function bindBuzzer(buttonEl, getContext, onCaptured) {
    let submittedRound = null;

    const handler = async () => {
      const ctx = getContext();
      if (!ctx || !ctx.enabled || !ctx.roundId || !ctx.playerId) return;
      if (submittedRound === ctx.roundId) return;

      const tapServerMs = estimatedServerNow();
      submittedRound = ctx.roundId;
      onCaptured?.(tapServerMs);

      try {
        await submitBuzz({
          playerId: ctx.playerId,
          playerName: ctx.playerName,
          roundId: ctx.roundId,
          buzzerOpensAt: ctx.buzzerOpensAt,
          buttonOpenedAtServerMs: ctx.buttonOpenedAtServerMs,
          reducedAccuracy: ctx.reducedAccuracy,
          tapServerMs
        });
      } catch (err) {
        submittedRound = null;
        throw err;
      }
    };

    buttonEl.addEventListener('pointerdown', () => {
      handler().catch(err => {
        console.error('[buzzer] submit failed', err);
        window.dispatchEvent(new CustomEvent('ikt-buzz-error', { detail: err }));
      });
    }, { passive: true });

    return {
      resetForRound(roundId) {
        if (submittedRound !== roundId) submittedRound = null;
      }
    };
  }

  function watchVisibility({ onHidden, onVisible }) {
    const fn = () => document.hidden ? onHidden?.() : onVisible?.();
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  }

  /**
   * One atomic RTDB write establishes the round. roundStartAt is resolved by
   * Firebase's server; no Host clock estimate is used to determine open time.
   */
  async function createRound(hostId = 'host', eligiblePlayerIds = []) {
    const root = requireDb().ref();
    const roundRef = requireDb().ref(`rounds/${GAME_CODE}`).push();
    const roundId = roundRef.key;

    const updates = {};
    updates[`rounds/${GAME_CODE}/${roundId}`] = {
      roundId,
      hostId,
      eligiblePlayerIds: eligiblePlayerIds.reduce((a, id) => { a[id] = true; return a; }, {}),
      roundStartAt: firebase.database.ServerValue.TIMESTAMP,
      readingMs: READING_MS,
      status: 'reading'
    };
    updates[`sessions/${GAME_CODE}`] = {
      gameCode: GAME_CODE,
      roundId,
      status: 'reading',
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    };

    await root.update(updates);
    return { roundId, readingMs: READING_MS, eligiblePlayerIds };
  }

  function watchRound(roundId, onRound) {
    const ref = requireDb().ref(`rounds/${GAME_CODE}/${roundId}`);
    const handler = snap => {
      const value = snap.val();
      if (!value) return;
      const roundStartAt = Number(value.roundStartAt);
      const readingMs = Number(value.readingMs ?? READING_MS);
      if (!Number.isFinite(roundStartAt) || !Number.isFinite(readingMs)) return;

      onRound({
        ...value,
        roundId,
        roundStartAt,
        readingMs,
        buzzerOpensAt: roundStartAt + readingMs
      });
    };
    ref.on('value', handler);
    return () => ref.off('value', handler);
  }

  async function markRoundOpen(roundId) {
    const sessionRef = requireDb().ref(`sessions/${GAME_CODE}`);
    const tx = await sessionRef.transaction(current => {
      // RTDB transactions first run against local cache, which may be null.
      // Optimistic candidate will be retried against actual server value.
      if (current === null) return {
        roundId, status: 'open', updatedAt: firebase.database.ServerValue.TIMESTAMP
      };
      if (current.roundId !== roundId || current.status !== 'reading') return;
      return { ...current, status: 'open', updatedAt: firebase.database.ServerValue.TIMESTAMP };
    }, undefined, false);
    console.info('[buzzer] markRoundOpen transaction', {roundId, committed:tx.committed, status:tx.snapshot?.val()?.status});
    if (!tx.committed) return false;
    // Never resurrect a settled round due to an async follow-up write.
    const current=await sessionRef.once('value');
    if(current.val()?.roundId!==roundId || current.val()?.status!=='open') return true;
    const roundRef=requireDb().ref(`rounds/${GAME_CODE}/${roundId}`);
    await roundRef.transaction(v=>{
      if(v===null) return; // don't create a phantom round
      if(v.status==='settled' || v.roundId!==roundId) return;
      return {...v,status:'open',openedObservedAt:firebase.database.ServerValue.TIMESTAMP};
    },undefined,false);
    return true;
  }

  async function closeRound(roundId, result = {}) {
    const active = await requireDb().ref(`sessions/${GAME_CODE}/roundId`).once('value');
    if (active.val() !== roundId) throw new Error('Cannot settle stale round');
    const root = requireDb().ref();
    const updates = {};
    updates[`rounds/${GAME_CODE}/${roundId}/status`] = 'settled';
    updates[`rounds/${GAME_CODE}/${roundId}/result`] = result;
    updates[`rounds/${GAME_CODE}/${roundId}/settledAt`] = firebase.database.ServerValue.TIMESTAMP;
    updates[`sessions/${GAME_CODE}/status`] = 'settled';
    updates[`sessions/${GAME_CODE}/updatedAt`] = firebase.database.ServerValue.TIMESTAMP;
    // Child updates preserve an override recorded concurrently by the Host.
    updates[`raceLogs/${GAME_CODE}/${roundId}/roundId`] = roundId;
    updates[`raceLogs/${GAME_CODE}/${roundId}/eligibleCount`] = result.eligibleCount ?? 0;
    updates[`raceLogs/${GAME_CODE}/${roundId}/ignoredIneligibleCount`] = result.ignoredIneligibleCount ?? 0;
    updates[`raceLogs/${GAME_CODE}/${roundId}/closeContenders`] = result.closeContenders || [];
    updates[`raceLogs/${GAME_CODE}/${roundId}/automaticResult`] = result;
    updates[`raceLogs/${GAME_CODE}/${roundId}/loggedAt`] = firebase.database.ServerValue.TIMESTAMP;
    await root.update(updates);
  }

  async function overrideWinner(roundId, playerId, playerName, autoResult) {
    if (!autoResult?.order?.some(b => b.playerId === playerId)) {
      throw new Error('Override player must have a recorded buzz.');
    }
    const ref = requireDb().ref(`raceLogs/${GAME_CODE}/${roundId}/overrideResult`);
    await ref.set({playerId, playerName, chosenAt: firebase.database.ServerValue.TIMESTAMP});
    await requireDb().ref(`rounds/${GAME_CODE}/${roundId}/overrideResult`).set({
      playerId, playerName, chosenAt: firebase.database.ServerValue.TIMESTAMP
    });
  }

  async function getRaceLogs() {
    const snap = await requireDb().ref(`raceLogs/${GAME_CODE}`).once('value');
    return snap.val() || {};
  }

  // Deterministic, round-specific, network-neutral close-race tiebreak.
  // FNV-1a 32-bit is sufficient here: auditability matters, not cryptographic security.
  function roundPlayerHash(roundId, playerId) {
    const s = `${roundId}|${playerId}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function settleRound(roundId, buzzerOpensAtServerMs, { onFirstBuzz, eligiblePlayerIds = [] } = {}) {
    const eligible = new Set(eligiblePlayerIds);
    const buzzesRef = requireDb().ref(`buzzes/${GAME_CODE}/${roundId}`);
    const collected = new Map();
    let settleTimer = null;
    let noBuzzTimer = null;
    let ignoredIneligibleCount = 0;
    let finished = false;
    let resolvePromise;

    const cleanup = () => {
      buzzesRef.off('child_added', onChild);
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (noBuzzTimer) { clearTimeout(noBuzzTimer); noBuzzTimer = null; }
    };

    const promise = new Promise(resolve => { resolvePromise = resolve; });

    const finish = (reason = null) => {
      if (finished) return;
      finished = true;
      cleanup();

      const unique = new Map();
      for (const b of collected.values()) {
        if (!eligible.has(b.playerId) || !Number.isFinite(Number(b.tapServerMs))) continue;
        const previous = unique.get(b.playerId);
        if (!previous || Number(b.tapServerMs) < Number(previous.tapServerMs)) unique.set(b.playerId, b);
      }
      const valid = [...unique.values()].sort((a, b) => Number(a.tapServerMs) - Number(b.tapServerMs));

      if (!valid.length) {
        resolvePromise({ winner: null, tied: [], order: [], closeContenders: [], closeRace: false, ignoredIneligibleCount, reason: reason || 'no-buzzes' });
        return;
      }

      const earliestTap = Number(valid[0].tapServerMs);
      const contenders = valid.filter(
        b => (Number(b.tapServerMs) - earliestTap) <= PROVISIONAL_TIE_BAND_MS
      );

      const scoredContenders = contenders.map(b => ({
        ...b,
        tieBreakHash: roundPlayerHash(roundId, b.playerId)
      })).sort((a, b) => {
        if (a.tieBreakHash !== b.tieBreakHash) return a.tieBreakHash - b.tieBreakHash;
        return String(a.playerId).localeCompare(String(b.playerId));
      });

      const winnerEntry = scoredContenders[0];
      const anomalies = valid.filter(b => Number(b.deltaFromOpenMs) < 0).map(b => ({
        playerId: b.playerId,
        playerName: b.playerName,
        deltaFromOpenMs: b.deltaFromOpenMs
      }));

      const result = {
        winner: winnerEntry.playerId,
        ignoredIneligibleCount,
        winnerName: winnerEntry.playerName,
        tied: [],
        closeRace: contenders.length > 1,
        closeContenders: scoredContenders.map(b => ({
          playerId: b.playerId,
          playerName: b.playerName,
          tapServerMs: b.tapServerMs,
          deltaFromOpenMs: b.deltaFromOpenMs,
          tieBreakHash: b.tieBreakHash,
          receivedAt: b.receivedAt,
          calibration: b.calibration || null
        })),
        tieBreakMethod: contenders.length > 1 ? 'hash-roundId-playerId' : 'tap-time',
        provisionalTieBandMs: PROVISIONAL_TIE_BAND_MS,
        timingAnomalies: anomalies,
        openTimeMismatches: valid.filter(b => Number.isFinite(Number(b.buzzerOpensAt)) &&
          Math.abs(Number(b.buzzerOpensAt) - buzzerOpensAtServerMs) > 2).map(b => ({
          playerId: b.playerId, playerName: b.playerName,
          hostOpensAt: buzzerOpensAtServerMs, phoneOpensAt: Number(b.buzzerOpensAt),
          differenceMs: Number(b.buzzerOpensAt) - buzzerOpensAtServerMs
        })),
        order: valid
      };

      console.log(
        `[buzzer] winner: ${winnerEntry.playerName || winnerEntry.playerId}` +
        (contenders.length > 1 ? ' (close race resolved by round/player hash)' : '')
      );
      console.table(valid.map(b => ({
        player: b.playerName || b.playerId,
        afterOpenMs: Number(b.tapServerMs) - buzzerOpensAtServerMs,
        afterEarliestTapMs: Number(b.tapServerMs) - earliestTap,
        serverReceiveMs: b.receivedAt,
        perfOffsetMs: b.calibration?.perfClockOffsetMs,
        wallOffsetMs: b.calibration?.wallClockOffsetMs,
        bestRttMs: b.calibration?.bestRttMs,
        rttSpreadMs: b.calibration?.rttSpreadMs,
        offsetSpreadMs: b.calibration?.offsetSpreadMs,
        calibrationAgeMs: b.calibration?.ageMs,
        closeRaceHash: contenders.some(c => c.playerId === b.playerId)
          ? roundPlayerHash(roundId, b.playerId)
          : null
      })));

      resolvePromise(result);
    };

    const onChild = snap => {
      const b = snap.val() || {};
      if (b.roundId && b.roundId !== roundId) return;
      if (!eligible.has(b.playerId)) {
        ignoredIneligibleCount++;
        console.warn('[buzzer] ignored ineligible player', b.playerId, roundId);
        return;
      }
      collected.set(snap.key, { ...b, _pushKey: snap.key });

      if (!settleTimer) {
        onFirstBuzz?.(b);
        settleTimer = setTimeout(finish, SETTLEMENT_MS);
      }
    };

    buzzesRef.on('child_added', onChild);
    // A round with no taps must still settle and unlock all connected phones.
    // Host can wake from sleep without a clock anchor. Keep an auto-close
    // watchdog alive rather than throwing and abandoning settlement.
    let closeDelay = AUTO_CLOSE_AFTER_OPEN_MS + READING_MS;
    try {
      if (isCalibrated()) closeDelay = Math.max(0, buzzerOpensAtServerMs - estimatedServerNow()) + AUTO_CLOSE_AFTER_OPEN_MS;
    } catch (_) { /* retain safe fallback */ }
    noBuzzTimer = setTimeout(() => finish('auto-close'), closeDelay);

    return {
      promise,
      endRound() { finish('host-ended'); },
      cancel(reason = 'cancelled') {
        if (finished) return;
        finished = true;
        cleanup();
        resolvePromise({ winner: null, tied: [], order: [], cancelled: true, reason });
      }
    };
  }

  async function runCalibrationLab(playerId, runs = 20, onProgress) {
    const rows = [];
    for (let i = 0; i < runs; i++) {
      const result = await calibrate(playerId);
      rows.push({
        run: i + 1,
        perfClockOffsetMs: result.perfClockOffsetMs,
        wallClockOffsetMs: result.wallClockOffsetMs,
        bestRttMs: result.bestRttMs,
        rttSpreadMs: result.rttSpreadMs,
        offsetSpreadMs: result.offsetSpreadMs
      });
      onProgress?.(i + 1, runs, rows[rows.length - 1]);
    }

    // Use the monotonic performance-clock mapping for cross-run spread.
    // wallClockOffsetMs is logged only as a human-readable diagnostic.
    const offsets = rows.map(r => r.perfClockOffsetMs);
    const avg = offsets.reduce((a, b) => a + b, 0) / offsets.length;
    const variance = offsets.reduce((sum, x) => sum + Math.pow(x - avg, 2), 0) / offsets.length;
    const report = {
      runs,
      minOffsetMs: Math.min(...offsets),
      maxOffsetMs: Math.max(...offsets),
      offsetSpreadMs: Math.max(...offsets) - Math.min(...offsets),
      meanOffsetMs: avg,
      stdDevOffsetMs: Math.sqrt(variance),
      avgBestRttMs: rows.reduce((s, r) => s + r.bestRttMs, 0) / rows.length,
      maxRttSpreadMs: Math.max(...rows.map(r => r.rttSpreadMs)),
      maxWithinCalibrationOffsetSpreadMs: Math.max(...rows.map(r => r.offsetSpreadMs)),
      rows
    };

    await requireDb().ref(`calibrationLab/${GAME_CODE}/${playerId}`).push({
      ...report,
      savedAt: firebase.database.ServerValue.TIMESTAMP
    });

    return report;
  }

  window.IKT_BUZZER = {
    GAME_CODE,
    PROVISIONAL_TIE_BAND_MS,
    SETTLEMENT_MS,
    READING_MS,
    calibrate,
    clearCalibration,
    restoreCalibration,
    isCalibrated,
    getCalibrationDiagnostics,
    estimatedServerNow,
    enableAt,
    bindBuzzer,
    watchVisibility,
    createRound,
    watchRound,
    markRoundOpen,
    closeRound,
    overrideWinner,
    getRaceLogs,
    settleRound,
    runCalibrationLab,
    roundPlayerHash
  };
})();
