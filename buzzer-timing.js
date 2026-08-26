
/**
 * I KNOW THAT! — Buzzer Timing Layer (A5)
 *
 * Separate from the trivia app's existing Firestore sync.
 *
 * Locked design:
 *   RTDB ServerValue.TIMESTAMP calibration
 *   -> future absolute open time
 *   -> monotonic performance.now()
 *   -> pointerdown
 *   -> 75ms tie band
 *   -> 700ms settlement window
 *   -> permanent code BUZZ
 */
(() => {
  'use strict';

  const GAME_CODE = 'BUZZ';
  const TIE_BAND_MS = 75;
  const SETTLEMENT_MS = 700;
  const ROUND_OPEN_DELAY_MS = 5000;
  const CALIBRATION_SAMPLES = 7;
  const CALIBRATION_KEEP = 3;
  const EARLY_TAP_GRACE_MS = 15;
  const SCHEDULE_RECHECK_THRESHOLD_MS = 2;

  let db = null;
  let anchor = null; // { perfMs, serverMs, bestRttMs, worstKeptRttMs }

  function requireDb() {
    if (!db) db = firebase.database();
    return db;
  }

  async function calibrationSample(playerId, seq) {
    const safePlayer = String(playerId).replace(/[.#$[\]/]/g, '_');
    const ref = requireDb().ref(`calibration/${GAME_CODE}/${safePlayer}/${seq}`);

    // Critical RTT window is write -> write acknowledgement only.
    const p0 = performance.now();
    await ref.set(firebase.database.ServerValue.TIMESTAMP);
    const p1 = performance.now();

    // Readback is deliberately outside the timed RTT window.
    const snap = await ref.once('value');
    const serverStamp = Number(snap.val());

    ref.remove().catch(() => {});

    if (!Number.isFinite(serverStamp)) {
      throw new Error('Calibration server timestamp was not numeric.');
    }

    const rtt = p1 - p0;
    const estimatedServerAtP1 = serverStamp + rtt / 2;
    return { perfMs: p1, serverMs: estimatedServerAtP1, rtt };
  }

  async function calibrate(playerId) {
    const results = [];

    for (let i = 0; i < CALIBRATION_SAMPLES; i++) {
      try {
        results.push(await calibrationSample(playerId, i));
      } catch (err) {
        console.warn('[buzzer] calibration sample failed', err);
      }
    }

    if (!results.length) {
      throw new Error('Calibration failed. Check the RTDB URL/rules/network.');
    }

    results.sort((a, b) => a.rtt - b.rtt);
    const kept = results.slice(0, Math.min(CALIBRATION_KEEP, results.length));

    const avgOffset = kept.reduce(
      (sum, r) => sum + (r.serverMs - r.perfMs),
      0
    ) / kept.length;

    const refPerf = kept[0].perfMs;
    anchor = {
      perfMs: refPerf,
      serverMs: refPerf + avgOffset,
      bestRttMs: kept[0].rtt,
      worstKeptRttMs: kept[kept.length - 1].rtt
    };

    console.log(
      `[buzzer] calibrated ${kept.length}/${results.length}; ` +
      `best RTT ${anchor.bestRttMs.toFixed(1)}ms; ` +
      `worst kept ${anchor.worstKeptRttMs.toFixed(1)}ms`
    );

    return { ...anchor };
  }

  function clearCalibration() {
    anchor = null;
  }

  function isCalibrated() {
    return Boolean(anchor);
  }

  function getCalibration() {
    return anchor ? { ...anchor } : null;
  }

  function estimatedServerNow() {
    if (!anchor) throw new Error('Buzzer clock is not calibrated.');
    return anchor.serverMs + (performance.now() - anchor.perfMs);
  }

  function enableAt(targetServerMs, onOpen) {
    let cancelled = false;

    const check = () => {
      if (cancelled) return;

      const remaining = targetServerMs - estimatedServerNow();

      if (remaining > SCHEDULE_RECHECK_THRESHOLD_MS) {
        setTimeout(check, Math.max(1, remaining));
        return;
      }

      // Never unlock early. If rounding/jitter leaves us a fraction early,
      // spin through another task rather than trusting the timer callback.
      if (estimatedServerNow() + 0.01 < targetServerMs) {
        setTimeout(check, 1);
        return;
      }

      onOpen();
    };

    check();
    return () => { cancelled = true; };
  }

  async function submitBuzz({ playerId, playerName, roundId, buzzerOpensAt, tapServerMs }) {
    if (!roundId) throw new Error('No active round.');
    const earlyByMs = buzzerOpensAt - tapServerMs;

    // Client-side guard. Host settlement repeats this validation.
    if (earlyByMs > EARLY_TAP_GRACE_MS) {
      throw new Error(`Early buzz rejected (${earlyByMs.toFixed(1)}ms before open).`);
    }

    const ref = requireDb().ref(`buzzes/${GAME_CODE}/${roundId}`).push();
    await ref.set({
      playerId,
      playerName,
      roundId,
      tapServerMs,
      buzzerOpensAt,
      receivedAt: firebase.database.ServerValue.TIMESTAMP
    });

    return ref.key;
  }

  function bindBuzzer(buttonEl, getContext, onCaptured) {
    let submittedRound = null;

    const handler = async (evt) => {
      // pointerdown is the timing event. No click handler is involved.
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
          tapServerMs
        });
      } catch (err) {
        submittedRound = null;
        throw err;
      }
    };

    buttonEl.addEventListener('pointerdown', (evt) => {
      handler(evt).catch(err => {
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
    const fn = () => {
      if (document.hidden) onHidden?.();
      else onVisible?.();
    };
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  }

  async function createRound(hostId = 'host') {
    if (!anchor) throw new Error('Host clock is not calibrated.');

    const sessionRef = requireDb().ref(`sessions/${GAME_CODE}`);
    const roundRef = requireDb().ref(`rounds/${GAME_CODE}`).push();
    const roundId = roundRef.key;

    // Clear only this new round's path. Old rounds remain for diagnostics.
    const buzzerOpensAt = estimatedServerNow() + ROUND_OPEN_DELAY_MS;

    await roundRef.set({
      roundId,
      hostId,
      createdAt: firebase.database.ServerValue.TIMESTAMP,
      buzzerOpensAt,
      status: 'reading'
    });

    await sessionRef.set({
      gameCode: GAME_CODE,
      roundId,
      buzzerOpensAt,
      status: 'reading',
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    });

    return { roundId, buzzerOpensAt };
  }

  async function markRoundOpen(roundId) {
    await Promise.all([
      requireDb().ref(`rounds/${GAME_CODE}/${roundId}`).update({
        status: 'open',
        openedObservedAt: firebase.database.ServerValue.TIMESTAMP
      }),
      requireDb().ref(`sessions/${GAME_CODE}`).update({
        status: 'open',
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      })
    ]);
  }

  async function closeRound(roundId, result = {}) {
    await Promise.all([
      requireDb().ref(`rounds/${GAME_CODE}/${roundId}`).update({
        status: 'settled',
        result,
        settledAt: firebase.database.ServerValue.TIMESTAMP
      }),
      requireDb().ref(`sessions/${GAME_CODE}`).update({
        status: 'settled',
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      })
    ]);
  }

  function settleRound(roundId, buzzerOpensAtServerMs, { onFirstBuzz } = {}) {
    return new Promise(resolve => {
      const buzzesRef = requireDb().ref(`buzzes/${GAME_CODE}/${roundId}`);
      const collected = new Map();
      let settleTimer = null;
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        buzzesRef.off('child_added', onChild);

        const valid = [...collected.values()].filter(b => {
          const early = buzzerOpensAtServerMs - Number(b.tapServerMs);
          if (early > EARLY_TAP_GRACE_MS) {
            console.warn(
              `[buzzer] rejecting impossible-early buzz from ${b.playerName || b.playerId}: ` +
              `${early.toFixed(1)}ms before open`
            );
            return false;
          }
          return Number.isFinite(Number(b.tapServerMs));
        });

        valid.sort((a, b) => {
          const dt = Number(a.tapServerMs) - Number(b.tapServerMs);
          if (Math.abs(dt) > 0.001) return dt;
          return Number(a.receivedAt || 0) - Number(b.receivedAt || 0);
        });

        if (!valid.length) {
          resolve({ winner: null, tied: [], order: [], reason: 'no-valid-buzzes' });
          return;
        }

        const first = valid[0];
        const tied = valid.filter(
          b => (Number(b.tapServerMs) - Number(first.tapServerMs)) <= TIE_BAND_MS
        );

        const result = {
          winner: tied.length > 1 ? null : first.playerId,
          winnerName: tied.length > 1 ? null : first.playerName,
          tied: tied.map(b => ({ playerId: b.playerId, playerName: b.playerName })),
          order: valid,
          tieBandMs: TIE_BAND_MS
        };

        console.table(valid.map(b => ({
          player: b.playerName || b.playerId,
          afterOpenMs: Number(b.tapServerMs) - buzzerOpensAtServerMs,
          afterFirstMs: Number(b.tapServerMs) - Number(first.tapServerMs),
          receivedAt: b.receivedAt
        })));

        resolve(result);
      };

      const onChild = snap => {
        const b = snap.val() || {};
        if (b.roundId && b.roundId !== roundId) return;
        collected.set(snap.key, b);

        if (!settleTimer) {
          onFirstBuzz?.(b);
          settleTimer = setTimeout(finish, SETTLEMENT_MS);
        }
      };

      buzzesRef.on('child_added', onChild);
    });
  }

  window.IKT_BUZZER = {
    GAME_CODE,
    TIE_BAND_MS,
    SETTLEMENT_MS,
    ROUND_OPEN_DELAY_MS,
    EARLY_TAP_GRACE_MS,
    calibrate,
    clearCalibration,
    isCalibrated,
    getCalibration,
    estimatedServerNow,
    enableAt,
    bindBuzzer,
    watchVisibility,
    createRound,
    markRoundOpen,
    closeRound,
    settleRound
  };
})();
