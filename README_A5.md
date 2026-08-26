# I KNOW THAT! — Buzzer A5 Clean Timing Test

This is an isolated buzzer fairness test. It does **not** use or modify the
existing trivia Host/TV Firestore sync.

## Firebase Realtime Database

Configured database URL:

`https://i-know-that-family-game-default-rtdb.firebaseio.com`

## Test URLs

Host:
- open the GitHub Pages root (`index.html`)

Players:
- open `player.html`

Permanent test code:
- `BUZZ`

No one re-enters a different code between builds.

## Locked A5 timing design

- RTDB `ServerValue.TIMESTAMP` calibration
- 7 samples, average the best 3
- RTT timed only around the write acknowledgement
- `performance.now()` monotonic anchor
- future absolute buzzer open time, 5 seconds ahead
- self-rechecking `setTimeout` so a callback cannot unlock early
- `pointerdown`, never `click`
- 75 ms tie band
- 700 ms settlement window
- >15 ms impossible-early claims rejected
- backgrounded/locked phone becomes PAUSED and must resync

## First test

1. Upload the contents of this folder to the buzzer-test GitHub repo root.
2. Open the root URL on the Host.
3. Open `/player.html` on two phones.
4. Enter two different player names.
5. Wait until both phones show READY and the Host shows both as READY.
6. Press START ROUND.
7. Both phones should remain on READ THE QUESTION / WAIT FOR GO.
8. At the future shared time, both switch to GO from their own calibrated clock.
9. Test with two people, one phone each.
10. Host shows either a clear winner or a 75 ms tie and timing diagnostics.

## Realtime Database rules

`database.rules.json` is included. These are intentionally permissive family-test
rules and are not production hardened.

Paste/import the contents into:
Firebase Console -> Realtime Database -> Rules

## Important

The existing files `app.js`, `questions.js`, `styles.css`, `firestore.rules`, etc.
are retained in this package but the A5 test pages do not load `app.js`.


## A5.1 — Host-entered player roster

- Host now enters the player names once.
- Phones no longer type their own names.
- Every phone sees the same Host-created name list.
- A phone selects its name and that roster entry becomes claimed/in use.
- Claimed names are disabled on the other phones.
- CHANGE NAME releases the claim.
- `onDisconnect()` also releases the claim if a phone/browser disconnects.
- Timing/fairness engine is unchanged from A5.
