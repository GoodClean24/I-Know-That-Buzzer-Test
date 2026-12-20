# I KNOW THAT! — Christmas Buzzer / Host Fallback Procedure

**Review specification only. No code changes. Neither repository is modified by this document.**

## Important: the buzzer is NOT integrated into the main game

Even if every A5.9 test passes, Christmas requires **two separate Host pages**:
- **Buzzer Test Host:** identifies who buzzed first.
- **Main Game Host (v3.1.1):** shows questions, controls scoring, wrong/pass, steals and reveals, and feeds the TV.

The **TV displays only the main game**, never the buzzer. Run them in separate browser tabs/windows or on separate Host devices, and keep both accessible.

### If buzzer testing passes — two-screen Host steps

1. Open the main game Host page and the separate main game TV page; confirm both joined the same main-game session. Open the separate Buzzer Test Host page and have all player phones join the buzzer test.
2. In the main game Host page, display/read the question. Start the buzzer round from the Buzzer Test Host page.
3. When the buzzer declares a winner, **announce that player's name aloud**. The buzzer result does not automatically score the main game.
4. Return to the **main game Host** and use its existing scoring controls to award that player's/team's points, or record WRONG/PASS and apply the appropriate steal procedure. Use the main game to trigger the answer reveal and next question.
5. Repeat for each question. Keep score in the main game, not in the separate buzzer test; if integration is unavailable, do not promise an automatic link between the two.

### If buzzer testing fails — fully manual Host steps

1. Use only the established main game Host and TV pages. Present and read the question.
2. Announce **GO**. Players raise a hand or use another visible physical signal. The Host chooses the first responder. If too close to judge, the Host makes the final game-show call or asks for another signal.
3. Host announces the chosen player and uses the **main game** award/wrong/pass controls and current steal procedure. Reveal answers using the main game, not the buzzer.
4. If any scoring/player control is missing or unreliable, **keep a paper score sheet**, announce manual score changes and continue questions without relying on the broken control. Do not claim the main game's scoring works until tested.

## Main game mandatory test — December 21 (parallel with buzzer Test 1)

Complete an actual **v3.1.1 Host + separate TV full playthrough** including **15 named players** (verify that the main game supports this; do not assume it does). Check and report: per-player scoring, award, WRONG/PASS, steals, answer reveal timing, and final results. If any part fails, document the manual paper-score/Host procedure used instead. This audit is still outstanding.

## December 22 deliverable — filmed-accuracy test runbook

Prepare a separate printable step-by-step runbook before accuracy testing. It must specify:
- **Camera:** 240-fps slow motion or faster, both screens and both fingertips in one shot; fixed camera angle and enough light to identify contact frames.
- **Signal:** two people start each race from the same clear GO signal. Swap people between phones halfway through the test.
- **Frame method:** identify the frame where each fingertip first touches the buzzer; count difference in frames; at 240 fps each frame is approximately **4.17 ms**. Record which finger touched first and gap in ms. Record the screen-opening frame difference separately.
- **Per-race log fields:** race number, video first player, video gap (ms), system winner, correct/wrong, and reduced-accuracy status. Note phone model and network for both players.
- **Scoring rule:** gaps **under 100 ms** are logged separately and **excluded** from the accuracy calculation. For races with video gaps **100 ms or more**, the agreed bar is **at least 25 counted races with no more than 2 incorrect winners**. Any miss around 200 ms or more requires investigation.

## Device availability

Confirm how many physical phones are available by **December 21**. If fewer than 15, run staged testing (for example 8 phones first, then all 15 when available). **Do not mark the 15-player load test as passed until 15 real devices have completed it.**

## Go / no-go milestones

- **Dec 21:** A5.9 Test 1 and main-game v3.1.1 full playthrough completed and reviewed.
- **Dec 22:** A5.9 Tests 2–6 completed and reviewed; filmed-accuracy runbook delivered.
- **Dec 23:** at least 25 counted filmed accuracy races and at least one 15-physical-phone load run complete.
- If a gate fails or slips, use the manual Host procedure above. Keep buzzer fixes in a separate build; do not edit frozen A5.9 during testing.
