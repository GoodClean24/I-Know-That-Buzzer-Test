# I KNOW THAT! — A5.9 Test 1 Runbook (10-minute readiness test)

**Test only in the I Know That Buzzer Test repository. No gameplay rounds during this test.**

## Setup before the 10-minute test

1. **Keep everything awake.** On the Host computer turn off automatic sleep and screen lock, plug it in, and keep the Host browser tab in front with no other window covering it. On all 15 phones turn Auto-Lock off temporarily, turn **Low Power Mode off**, and keep them charged or plugged in. Keep every phone unlocked on its Player Buzzer page for the entire 10 minutes.
2. **Deploy the correct build.** Upload the A5.9 *deploy label fix* package to **I Know That Buzzer Test** only. Hard refresh the Host page. Check that the Host's **EXPORT RACE CSV** downloads `IKT-BUZZ-A5-9-race-logs.csv`. Record the GitHub deployment commit hash. This build's Host and Player JavaScript links end in `?v=a5-9`; the three JavaScript files are unchanged. Do not use the old `?v=a5-8` pages.
3. **Each phone loads the new page.** The player page does **not** have a reliable on-screen build badge. Open `player.html?cb=a59test` on **each** phone after deployment, close that tab once, and reopen the same link. Keep it open for testing. The `?cb=` suffix reloads the page; the corrected `?v=a5-9` script links refresh the JavaScript. If any phone shows an unexpected old screen, stop and troubleshoot the deployment before starting.
4. **Copy the LIVE Firebase rules.** Open Firebase Console → **i-know-that-family-game** → **Realtime Database** → **Rules**. Copy the entire text from the console into a plain text file called `live-rtdb-rules.txt`. Compare it to `database.rules.json` in the A5.9 package; they must match and must not be expired. Confirm the database address is `https://i-know-that-family-game-default-rtdb.firebaseio.com`. **Do not modify Firestore rules.**
5. **Save old results if wanted.** In Realtime Database → Data, expand `raceLogs` → `BUZZ`. Export/save any earlier results you want to keep **before deleting anything**. Do not delete `raceLogs` as part of Test 1 cleanup.
6. **Clear stale test records.** Close all phone Player tabs. In Realtime Database → Data, delete only `players/BUZZ` and `calibration/BUZZ` (the `BUZZ` child within those paths). Check `sessions/BUZZ`: **delete that node if its status is not `settled` OR if it contains an old `roundId`.** Also inspect `rounds/BUZZ` and delete stale previous-test rounds. **Keep `roster/BUZZ` intact** so names remain available. Do not delete the parent paths for other game codes.
7. **Check every phone.** Open the corrected Player page, select/reclaim each person's name, and wait until the Host reads **15 CONNECTED / 15 READY** and START is enabled. Make a short list of all 15 phone models and each one's network (**Wi-Fi or cellular**). The **weakest phone** is the player with the **highest Best RTT** on the Host list at minute 0. Identify it, plus two other phones that will supply logs. Note the number of phones showing **REDUCED ACCURACY**. Take a screenshot of the Host player list (**minute 0**).

## Run Test 1

8. Start a 10-minute timer. **Do not start a buzzer round.** Leave the Host tab in front and all phones unlocked on the Player screen. At minute 10, take the second Host player-list screenshot.
9. **STOP RULE: If READY is lower than CONNECTED or START becomes greyed out, stop and send the logs.** Record the time and which phone changed state. Do not alter the app.

## Export the logs

10. **Host log.** On the Host, open the browser console: Chrome on Mac → View → Developer → JavaScript Console (or Option–Command–J); Safari → Settings → Advanced → enable Web Developer features, then Develop → Show JavaScript Console. Enter:

```javascript
copy(JSON.stringify(window.IKT_A59_READY_LOG.slice(-600), null, 2))
```

Paste the clipboard into a plain text file named `A59_HOST_READY.json`. If `copy()` is not available, enter `JSON.stringify(window.IKT_A59_READY_LOG.slice(-600), null, 2)` and copy the result manually. **Expect approximately 600 rows, roughly one per second.** Check adjacent timestamps in `at` are approximately 1 second apart; **any gap over 2 seconds invalidates the test** because the Host may have slept or been throttled.

11. **Phone refresh logs (at least three).** Collect from the weakest phone and two named others. iPhone: connect the phone to a Mac, enable Web Inspector in iPhone Safari settings, then use Safari on Mac → Develop → phone → Player page. Android: use Chrome remote inspection. In the phone console enter:

```javascript
copy(JSON.stringify(window.IKT_A59_REFRESH_LOG, null, 2))
```

Save as `A59_PHONE_1_REFRESH.json`, `A59_PHONE_2_REFRESH.json`, `A59_PHONE_3_REFRESH.json`. If `copy()` is unavailable, enter `JSON.stringify(window.IKT_A59_REFRESH_LOG, null, 2)` and copy the result. **Do not reload a phone before exporting: its in-memory log would be erased.**

12. **Report the measurements.** From the Host JSON report the minimum `ready - connected` across all rows (**must be zero in every row**) and the number of rows with `startEnabled:false` (**must be zero**). From the phone logs count `accepted`, `accepted-reduced`, `rejected`, `failed`, and `cancelled`. Report any phone that started a foreground resync, any WEAK SYNC or REDUCED ACCURACY labels, and any console warnings.
13. Send the Host JSON, three phone logs, live rules text, both screenshots, phone model/network list, three named log phones (including the weakest), reduced-accuracy count at minute 0, GitHub commit hash, and any warnings to the reviewer. **Do not start Test 2 until the reviewer approves Test 1.**

**Pass criteria:** roughly 600 regularly spaced Host rows; `ready === connected` and `startEnabled === true` in every row; no foreground calibration during idle refresh. If any condition fails, freeze and report it without changing code.
