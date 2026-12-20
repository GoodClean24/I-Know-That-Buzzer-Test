# I KNOW THAT! — A5.9 Readiness and Clock Corrections

**Buzzer-test repository only.** This package does not touch the main game. A5.9 modifies only the items from the A5.8 review, without redesign.

## Scope
- A still-valid anchor remains READY after settlement. Refresh only if it has aged at least 60 seconds, in the background.
- Idle background refresh begins around age 55–75 seconds. Try up to two candidates and retry a rejected candidate after 5–10 seconds while the original anchor remains safe (<115 seconds).
- Reduced-accuracy devices accept relaxed background candidates with offset spread at most 60ms; passing a strict candidate promotes them back to normal.
- Sleep detection clears Host and Player clock anchors. Host online/countdown and settlement auto-close tolerate a missing anchor.
- Host START does not block on unnecessary synchronous clock refresh if it already has a valid anchor.
- Roster disconnect handlers re-arm after a reclaim, not on every unchanged heartbeat.
- Refresh failure decisions re-read age after asynchronous work.
- Removed unused wakeRecoveryPending and lastReadyPublishedAt variables.
- CSV filename identifies A5.9.

## Test instrumentation
- Host: `window.IKT_A59_READY_LOG` holds 1Hz samples (up to 15 minutes) with connected count, READY count, START enabled state, and latest player background-refresh outcomes.
- Each phone: `window.IKT_A59_REFRESH_LOG` holds background accepted/rejected/cancelled/failed diagnostics.
- Latest refresh outcome is also published in existing player record for Host's 1Hz capture. This adds no new RTDB rules.
- No test has been run; these logs are instrumentation only.

## Exact changed code line ranges (A5.8 → A5.9)

### buzzer-player.js
- insert: A5.8 L63–62; A5.9 L63–77
- delete: A5.8 L65–66; A5.9 L80–79
- replace: A5.8 L77–77; A5.9 L90–90
- insert: A5.8 L211–210; A5.9 L224–224
- delete: A5.8 L214–215; A5.9 L228–227
- replace: A5.8 L473–473; A5.9 L485–485
- replace: A5.8 L491–491; A5.9 L503–503
- replace: A5.8 L499–499; A5.9 L511–512
- insert: A5.8 L504–503; A5.9 L517–518
- replace: A5.8 L520–521; A5.9 L535–538
- replace: A5.8 L523–523; A5.9 L540–540
- replace: A5.8 L533–534; A5.9 L550–556
- replace: A5.8 L536–536; A5.9 L558–558
- replace: A5.8 L554–554; A5.9 L576–577
- replace: A5.8 L558–559; A5.9 L581–593
- insert: A5.8 L629–628; A5.9 L663–664
- replace: A5.8 L686–686; A5.9 L722–722
- insert: A5.8 L689–688; A5.9 L725–725
- delete: A5.8 L714–714; A5.9 L751–750

### buzzer-host.js
- replace: A5.8 L51–51; A5.9 L51–52
- replace: A5.8 L87–87; A5.9 L88–88
- replace: A5.8 L369–369; A5.9 L370–370
- replace: A5.8 L417–417; A5.9 L418–421
- insert: A5.8 L428–427; A5.9 L432–432
- replace: A5.8 L439–439; A5.9 L444–447
- insert: A5.8 L563–562; A5.9 L571–586
- insert: A5.8 L575–574; A5.9 L599–599
- replace: A5.8 L584–584; A5.9 L609–612

### buzzer-timing.js
- replace: A5.8 L516–516; A5.9 L516–521

## Six live acceptance tests
1. Fifteen phones idle 10 min: all READY continuously and START stays enabled; export Host 1Hz log.
2. Five lobby reloads, swipe-close/reopen, wait 90s: roster remains exclusively claimed.
3. END ROUND during reading: session never reopens after settlement.
4. Phone locked 90s: name preserved and READY within 10s of wake.
5. Host lid closed 2 min: anchor invalidates and recovers; players visible.
6. Five back-to-back rounds: all healthy phones READY within 3s after settle.

**Static syntax checks only passed. No live Firebase, 15-device or film accuracy validation performed.**
