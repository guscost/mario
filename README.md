# Super Mario Bros. in TypeScript

A deterministic, frame- and sub-pixel-accurate implementation of the NES *Super Mario Bros.* engine written in strict TypeScript.

Rather than emulating a 6502 CPU at the instruction level, this codebase directly models every subsystem of Nintendo's original engine—fixed-point kinematics, the rolling two-page collision `BlockBuffer`, the 8-step streaming `AreaParserTaskHandler`, 6-slot enemy/special-object RAM aliasing, OAM sprite shuffling and 8-sprites-per-scanline PPU evaluation, `VRAM_Buffer1` / `VRAM_Buffer2` contention, parameterized NMI CPU cycle-overrun (lag-frame) estimation, and 4-channel Web Audio APU synthesis.

No copyrighted ROM assets are hardcoded in source: at startup, [`loadRomData`](./src/romLoader.ts#L144) validates an iNES *Super Mario Bros.* image (32 KB PRG-ROM + 8 KB CHR-ROM) and populates all runtime level/enemy streams, physics/scenery/palette lookup tables, music tracks, and CHR pattern tables directly from the ROM bytes. The engine replays full-game FCEUX (`.fm2`) and BizHawk (`.bk2`) tool-assisted speedruns—including 85,000+ frame warpless, all-items, and glitch-heavy playarounds—to World 8-4 victory with exact frame, lag, score, and coordinate parity.

---

## Table of Contents

1. [Quick Start & Build](#quick-start--build)
2. [Browser Controls & Live Hardware Parameters](#browser-controls--live-hardware-parameters)
3. [Architecture & Source Directory Map](#architecture--source-directory-map)
4. [Control Flow Charts & Engine Walkthrough](#control-flow-charts--engine-walkthrough)
   - [1. Boot, ROM Extraction & Browser Frame Loop](#1-boot-rom-extraction--browser-frame-loop)
   - [2. Console & Operating-Mode State Machine (`WorldOneGame`)](#2-console--operating-mode-state-machine-worldonegame)
   - [3. Single-Frame Gameplay Execution (`AreaAttempt.step`)](#3-single-frame-gameplay-execution-areaattemptstep)
   - [4. Enemy Slot Dispatch, Stream Spawning & Slot-5 Aliasing (`EnemySystem`)](#4-enemy-slot-dispatch-stream-spawning--slot-5-aliasing-enemysystem)
   - [5. PPU VRAM Upload, OAM Scanline Evaluation & Web Audio Pipeline](#5-ppu-vram-upload-oam-scanline-evaluation--web-audio-pipeline)
5. [Hardware-Fidelity Subsystems in Detail](#hardware-fidelity-subsystems-in-detail)
6. [Glitches & NES Compatibility](#glitches--nes-compatibility)
7. [Testing, TAS Movie Verification & Lag-Model Tooling](#testing-tas-movie-verification--lag-model-tooling)

---

## Quick Start & Build

### Prerequisites

- **Node.js** 20+ and **npm**
- A standard NTSC *Super Mario Bros.* iNES ROM (`2 × 16 KB` PRG-ROM, `1 × 8 KB` CHR-ROM, Mapper 0 / NROM)

### Install & Bundle

```bash
npm install
npm run build
```

`npm run build` runs `tsc` (with `strict`, `noUnusedLocals`, `noUnusedParameters`, and `noFallthroughCasesInSwitch` enabled in [`tsconfig.json`](./tsconfig.json)) followed by `esbuild` to bundle [`src/index.ts`](./src/index.ts) into `www/index.js`.

### Run in the Browser

Serve the `www/` directory over HTTP (for example with `npx serve www` or `python3 -m http.server -d www 8080`) and open the page:

- If `www/smb.nes` is present, [`tryLoadDefaultRom`](./src/index.ts#L842) fetches and boots it automatically.
- Otherwise, [`bindManualRomUpload`](./src/index.ts#L817) displays an overlay accepting a `.nes` ROM via file picker or drag-and-drop.
- IPS patches (`.ips`) can be applied on top of the loaded base ROM with the **Load Patch (.ips)** button in the bottom config panel, or by serving a `Super Kaizo Bros.ips` next to `smb.nes` (auto-applied at boot, falling back to the unpatched ROM if missing or invalid). [`applyIpsPatch`](./src/ipsPatch.ts) applies literal and RLE records to a copy of the raw `.nes` bytes before [`loadRomDataWithPatch`](./src/romLoader.ts) parses it, so every fixed-offset table loader reads the patched bytes. This only works for patches that keep the PRG/CHR table offsets intact — `Super Kaizo Bros.ips` does (its pointer tables are byte-identical and its CHR write lands exactly on the title-screen slice).

---

## Browser Controls & Live Hardware Parameters

Input bindings and parameter clamping live in [`src/browserInput.ts`](./src/browserInput.ts), wired by [`startGame`](./src/index.ts#L308):

| Action | Player 1 (Keyboard) | Player 2 (Numpad) |
| :--- | :--- | :--- |
| **D-Pad** | `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight` | `Numpad8` / `Numpad5` / `Numpad4` / `Numpad6` |
| **A (Jump / Swim)** | `Space` or `Z` | `Numpad2` |
| **B (Run / Fireball / World Select)** | `X` or `Left Shift` / `Right Shift` | `Numpad1` |
| **Start (Start / Pause)** | `Enter` | `Numpad0` |
| **Select (1P / 2P Toggle)** | `C` | `NumpadDecimal` |

On mobile and touch devices, an on-screen NES touch pad (D-pad with slide support, B/A buttons with single-thumb `B+A` seam bridging, and `Select`/`Start`) appears automatically between the game viewport and hardware configuration panel.

### Session & TAS Shortcuts

| Shortcut | Behavior | Implementation |
| :--- | :--- | :--- |
| `F` | Toggle full-screen mode (native Fullscreen API with viewport fallback on iOS) | [`toggleFullscreen`](./src/index.ts#L136) |
| `R` | Warm reset (retains top score via `$a5` signature, resets to title) | [`WorldOneGame.reset`](./src/worldOneGame.ts#L188), [`TopScoreStore.reset`](./src/topScore.ts#L32) |
| `Ctrl` + `1`..`9` | Save deterministic RLE input-history quicksave to `localStorage` slot `1..9` | [`saveQuicksaveSlot`](./src/quicksave.ts#L201), [`InputHistory`](./src/quicksave.ts#L104) |
| `1`..`9` | Replay and restore quicksave slot `1..9` | [`loadQuicksaveSlot`](./src/quicksave.ts#L221), [`replayQuicksave`](./src/quicksave.ts#L230) |
| `M` or Drag & Drop | Load and play a `.fm2` (FCEUX) or `.bk2` (BizHawk) TAS movie | [`handleMovieFile`](./src/index.ts#L453), [`parseMovieFile`](./src/movie.ts#L112) |
| `Escape` | Exit full screen or stop active TAS movie playback | [`stopMovie`](./src/index.ts#L433) |

### Configurable Hardware Parameters

The browser UI exposes live and boot-time hardware controls read by [`readBootOptions`](./src/index.ts#L336), [`readMovieOptions`](./src/index.ts#L348), and [`syncLiveConfigFromInputs`](./src/index.ts#L356):

- **Frame Rate & Speed**: NTSC (`60.0988 Hz`), PAL (`50.007 Hz`), custom FPS, and `0.25×–8×` playback speed (with pitch-compensated Web Audio synthesis in [`GameAudio.setPlaybackSpeed`](./src/gameAudio.ts#L422)).
- **Scanline Sprite Limit**: Hardware `8` sprites/scanline or unlimited (`0`) via [`evaluatePackedSpriteScanlines`](./src/spriteEvaluation.ts#L23).
- **ROM `localStorage` Cache**: Optional `"Cache ROM in localStorage"` toggle ([`saveCachedRom`](./src/romLoader.ts#L63), [`loadCachedRom`](./src/romLoader.ts#L75), [`clearCachedRom`](./src/romLoader.ts#L71)) that boots immediately on reload when cached and removes the stored ROM when unchecked.
- **Power-On State (`PowerOnBootOptions`)**: Initial `IntervalTimerControl` (`$077f`), `FrameCounter` (`$09`), 7-byte `PseudoRandomBitReg` hex seed (`$07a7–$07ad`, default `a5000000000000`), boot LFSR shifts, World Select unlock, and TAS boot/area-init lag-frame counts ([`preparePowerOnTitle`](./src/worldOneGame.ts#L401)).

---

## Architecture & Source Directory Map

```text
src/
├── index.ts                     # Browser DOM shell, RAF catch-up loop, ROM/movie/quicksave wiring
├── browserInput.ts              # P1/P2 keycode mapping and numeric UI parameter clamping
├── frameRenderer.ts             # Full-frame PPU + OAM compositor (title, intermission, playfield)
├── romLoader.ts                 # iNES header validation and PRG/CHR table extraction orchestrator
│
├── worldOneGame.ts              # Top-level NMI & operating-mode state machine (Title/Demo/Intermission/Game/GameOver)
├── areaAttempt.ts               # Single-area gameplay orchestrator (GameCoreRoutine, entrances, pipes, castle end, VRAM DMA)
├── nmiEstimate.ts               # Parameterized post-Sprite-0 CPU cycle estimator for hardware lag frames
├── vramBuffer1Budget.ts         # VRAM_Buffer1 ($0300) byte-offset tracker & ColorRotation contention gate
│
├── player.ts                    # Mario physics, sub-pixel motion, crouch/climb/swim/jumpspring, BG & platform collision
├── fireballs.ts                 # Two-slot player fireball projectiles, terrain bounce, even-frame enemy hitboxes
├── airBubbles.ts                # Three-slot underwater rising air bubbles driven by LFSR low bits
├── blockObjects.ts              # Bumped ?/brick blocks, coin bricks, shattered chunks, deferred metatile restore
├── powerUps.ts                  # Special slot-5 mushroom/flower/star/1-UP handler & slot-5 Koopa/object RAM aliasing
├── miscObjects.ts               # Nine-slot pool for Hammer Bro/Bowser hammers ($00-$05) & jumping coins ($06-$08)
├── flagpole.ts                  # End-of-level flagpole grab tiers, synchronized flag descent & score rise
├── scorePopup.ts                # 48-tick rising score/1-UP popups (FloateyNumbersRoutine)
├── objectMotion.ts              # Shared fixed-point horizontal/vertical kinematics & patrol routines
├── randomRegister.ts            # 7-byte LFSR PRNG ($07a7-$07ad) shifted once per NMI
├── demoScript.ts                # Attract-mode controller/timing playback (DemoEngine)
├── playerSave.ts                # 1P/2P OnscreenPlayerInfo / OffscreenPlayerInfo & TransposePlayers swap
├── topScore.ts                  # 6-digit BCD-style top score & $a5 warm-boot validation
│
├── enemies.ts                   # 6-slot EnemySystem orchestrator, stream spawning, cannons, pair/player/fireball hits
├── enemyData.ts                 # Streaming 2/3-byte enemy, group, page-control, and sub-area entrance reader
├── enemyActors/
│   ├── tablesAndBoxes.ts        # PRG-ROM enemy tables, EnemySprite/pose types, bounding-box & offscreen math
│   ├── normalAndWinged.ts       # NormalEnemy (Goomba/Koopa/Buzzy/Dummy, shell states) & Paratroopa variants
│   ├── rangedAndHazards.ts      # PipePlant, BulletBill, Lakitu, Spiny, HammerBro, Podoboo, Retainer, NoRunEnemy
│   ├── aquatic.ts               # Flying/Swimming Cheep-Cheeps & Bloober
│   ├── platformsAndVines.ts     # BalanceLift, VerticalLift, Oscillating/Horizontal/Drop/Right platforms, Jumpspring, Vine
│   ├── bowserAndFirebar.ts      # Two-slot linked Bowser, OccupiedBowserRear, BowserFlame, short/long Firebars
│   └── slotEstimate.ts          # EnemySlotOccupant union & per-slot NMI cycle-estimation work counters
│
├── areaPointer.ts               # World/Area -> packed pointer -> PRG area/enemy stream resolver
├── areaParser.ts                # Column-by-column scenery, terrain, and 47-handler level-object decoder
├── areaParserTasks.ts           # 8-step column-set VRAM tile + packed attribute-table task state machine
├── areaScroll.ts                # Camera ScrollHandler & 32px column-set streaming controller
├── blockBuffer.ts               # Rolling two-page (32x13) metatile collision buffer & byte-wrapped probes
├── metatileResolver.ts          # Metatile -> 2x2 CHR tile quad & solidity/coin/enemy-blocking predicates
│
├── chrDecoder.ts                # 2bpp 8x8 CHR-ROM tile decoder with revision-invalidated cache
├── nametableModel.ts            # Tile + 2-bit quadrant attribute grid & NES VRAM command-buffer interpreter
├── paletteModel.ts              # $3f00-$3f1f area/snow/mushroom/Bowser/Fiery/Luigi palette resolver & RGB LUTs
├── backgroundRenderer.ts        # Fine-scrolled 256x240 nametable + fixed HUD overlay renderer & BG occluder
├── spriteEvaluation.ts          # Hardware OAM per-scanline 8-sprite admission evaluator
├── spriteRenderer.ts            # CHR bank-0 sprite tile composers, row-queueing, and reverse-OAM layer painter
├── statusBarRenderer.ts         # HUD status bar, life/time-up/game-over cards, title screen, and world select
├── gameText.ts                  # SMB text tile encoding & WriteWarpZone VRAM banner builder
│
├── gameAudio.ts                 # Web Audio APU synthesizer (Pulse 1/2, Triangle, 15-bit LFSR Noise) & SoundEngine
├── musicSequencer.ts            # 4-channel SMB1 music bytecode sequencer (headers, note lengths, envelopes)
│
├── movieHeaders.ts              # Shared Movie/MovieFrame types & case-insensitive header readers
├── movie.ts                     # Format auto-detector & MoviePlayer (boot frames + lag-NMI drop modeling)
├── fm2.ts                       # FCEUX .fm2 text & binary input-log parser
├── bk2.ts                       # BizHawk .bk2 ZIP archive (Deflate/Stored) & LogKey input-log parser
├── quicksave.ts                 # RLE input-history serializer & deterministic game+audio state replayer
│
└── constants/                   # PRG/CHR buffers & hardware constants populated by loadRomData()
    ├── areaPointers.ts          # WorldAddrOffsets, AreaAddrOffsets, AreaDataHOffsets, EnemyAddrHOffsets
    ├── bitmasks.ts              # Sound/music bitflags (Sfx_*, *Music) & GameSoundCues types
    ├── chrBytes.ts              # 8 KB chrBytes buffer, TitleScreenData slice ($1ec0), revision counter
    ├── enemyIds.ts              # Numeric object IDs ($00 GreenKoopa .. $35 RetainerObject)
    ├── gameConstants.ts         # Worlds, levels, joypad button bits, WarpZoneDestinations, HalfwayPageNybbles
    ├── gameTimers.ts            # NTSC_FRAME_RATE (60.0988), INTERVAL_TIMER_RELOAD ($14), FlagpoleScore*
    ├── levelData.ts             # Extracted 34 area ($fd-terminated) and 34 enemy ($ff-terminated) streams
    ├── metatileGraphics.ts      # Palette0_MTiles .. Palette3_MTiles 2x2 tile tables
    ├── metatiles.ts             # Named metatile IDs (bricks, ?-blocks, coins, pipes, flagpole, axe, vine)
    ├── musicData.ts             # Rebased PRG music headers, streams, note lengths, and frequency dividers
    ├── nesPalette.ts            # 64-color NES 2C02 master palette (#RRGGBB)
    ├── palettes.ts              # Water/Ground/Underground/Castle/Snow/Mushroom/Bowser PPU palette streams
    ├── physics.ts               # Jump/fall/friction/max-speed/climb PRG lookup tables
    ├── ppuRegisters.ts          # Reference NES PPU/APU/DMA/Joypad hardware register addresses
    ├── ramAddresses.ts          # Reference SMB1 zero-page & work-RAM symbol map (used by comparison scripts)
    ├── scenery.ts               # Background/foreground scenery tables
    ├── terrain.ts               # TerrainMetatiles & TerrainRenderBits column bitmasks
    └── victoryMessages.ts       # Toad/Peach rescue & World Select VRAM message buffers
```

---

## Control Flow Charts & Engine Walkthrough

### 1. Boot, ROM Extraction & Browser Frame Loop

At startup, [`bootstrap`](./src/index.ts#L858) loads the iNES ROM via [`loadRomData`](./src/romLoader.ts#L144). Validating level streams and music headers *before* mutating any shared typed arrays guarantees that uploading an invalid file never corrupts an already-running session. Once initialized, [`loop`](./src/index.ts#L746) runs a fixed-timestep accumulator at `frameRate × playbackSpeed`, stepping either [`MoviePlayer.step`](./src/movie.ts#L79) or [`WorldOneGame.stepWithAudio`](./src/worldOneGame.ts#L372) and compositing the resulting PPU/OAM state through [`FrameRenderer.renderToSink`](./src/frameRenderer.ts#L162), which uploads the frame through a WebGL texture blit (falling back to 2D `putImageData`) via [`createFrameSink`](./src/frameSink.ts).

```mermaid
flowchart TD
    Boot["bootstrap() — src/index.ts"] --> FetchRom{"Fetch www/smb.nes?"}
    FetchRom -- "200 OK" --> ParseRom["parseInesRom() & loadRomData() — src/romLoader.ts"]
    FetchRom -- "Missing / Error" --> UploadUI["bindManualRomUpload() (File Picker / Drag & Drop)"]
    UploadUI --> ParseRom

    ParseRom --> Validate["Validate iNES NROM Header + TitleScreenData\nextractLevelData() & loadMusicData()"]
    Validate --> PopulateTables["Populate PRG/CHR TypedArrays:\nareaPointers, palettes, scenery, terrain, physics,\ngameTimers, demoScript, areaParser, enemyTables,\naudioTables, playerTables, spriteRenderer, chrBytes"]

    PopulateTables --> StartGame["startGame() — src/index.ts\nCreate WorldOneGame + FrameRenderer + GameAudio"]
    StartGame --> RAF["requestAnimationFrame(loop)"]

    RAF --> Accum["Accumulate elapsed ms (capped to maxCatchUpFrames)"]
    Accum --> StepCheck{"elapsed >= effectiveFrameMs?"}
    StepCheck -- "Yes (Active Movie)" --> MovieStep["MoviePlayer.step(game, gameAudio) — src/movie.ts\nModel boot frames + dropped lag NMIs"]
    StepCheck -- "Yes (Live Input)" --> LiveStep["WorldOneGame.stepWithAudio(p1, gameAudio, p2)\nInputHistory.recordFrame()"]
    MovieStep --> ConsumeTick["elapsed -= effectiveFrameMs"]
    LiveStep --> ConsumeTick
    ConsumeTick --> StepCheck

    StepCheck -- "No" --> Render["FrameRenderer.renderToSink(frameSink, game, maxSpritesPerScanline)\nupdateRegisterReadout()"]
    Render --> RAF
```

---

### 2. Console & Operating-Mode State Machine (`WorldOneGame`)

[`WorldOneGame`](./src/worldOneGame.ts#L110) reproduces the NES NMI handler (`NMI` → `OperModeExecutionTree` / `ScreenRoutines` in `docs/SMBDIS_ASM.txt`). Every frame in [`advanceGameplay`](./src/worldOneGame.ts#L444):

1. Uploads pending VRAM/OAM state from the previous frame ([`AreaAttempt.upload`](./src/areaAttempt.ts#L760)) and checks `Start` pause debounce (`0x2b` ticks).
2. Ticks the shared 21-frame `IntervalTimerControl` (`$077f`, `20 → 0` wrap), `FrameCounter` (`$09`), and 7-byte LFSR [`advanceRandomRegister`](./src/randomRegister.ts#L10).
3. Shuffles OAM sprite group offsets ([`shuffleSpriteOffsets`](./src/areaAttempt.ts#L835)) when `screen === 'playing'`.
4. Dispatches the active screen/operating mode (`title`, `demo`, `areaIntro` / `areaTransition` / `retry` preload, `timeUp`, `gameOver`, or active `AreaAttempt`).
5. Evaluates [`estimatedNmiOverran`](./src/areaAttempt.ts#L556), steps [`GameAudio.step`](./src/gameAudio.ts#L499), and resolves event-music completion gates ([`resolveMusicGates`](./src/areaAttempt.ts#L1310)) for the *following* frame.

```mermaid
flowchart TD
    Entry["WorldOneGame.stepWithAudio(p1, audio, p2)"] --> Advance["advance() — src/worldOneGame.ts"]
    Advance --> UploadAndClocks["1. Upload prior frame (AreaAttempt.upload)\n2. Debounce Start/Select & PauseRoutine\n3. UpdateTopScore()\n4. Tick IntervalTimerControl ($077f), FrameCounter ($09), LFSR PRNG"]

    UploadAndClocks --> Paused{"Paused?"}
    Paused -- "Yes" --> AudioPass
    Paused -- "No" --> PrepCheck{"preparingIntermission?\n(intermissionSetupTicks > 0)"}

    PrepCheck -- "Yes" --> SetupTick["Decrement setup ticks;\nemit Silence on area init"] --> EstOverrun

    PrepCheck -- "No" --> ModeSwitch{"game.screen"}

    ModeSwitch -- "'title'" --> TitleMode["Title / World Select / DemoEngine\n• B cycles world (when unlocked)\n• Select toggles 1P/2P\n• Start / A+Start -> startFromTitle()\n• demoTimer == 0 -> stepDemo()"]

    ModeSwitch -- "'areaIntro' | 'retry'\n| 'areaTransition'" --> Preload["Wait intermissionIntervals == 0\n-> stepAreaPreload()\nStream 12 column sets via AreaAttempt.stepPreload()\n+ 4 post-preload palette ticks -> screen = 'playing'"]

    ModeSwitch -- "'timeUp'" --> TimeUp["Hold TIME UP card -> transition to\n'retry' (lives > 0) or 'gameOver' (lives == 0)"]

    ModeSwitch -- "'gameOver'" --> GameOver["Game Over card:\nStart or timer == 0 -> terminateGame()\n(2P transposePlayers() swap or save ContinueWorld)"]

    ModeSwitch -- "'playing'" --> PlayCheck{"Transition / Exit Gate?"}
    PlayCheck -- "castleFlagTask == 'areaReady'" --> NextLevel["Advance to next area/level\n(arm hidden 1-UP in X-3 if coin threshold met)"]
    PlayCheck -- "pipeTransitionComplete /\nvineAscentComplete / cloudExitComplete" --> SubArea["Load warp zone, pipe intro, or\nsub-area entrance from EnemyDataStream"]
    PlayCheck -- "lifeLossReady" --> LoseLife["Decrement lives; compute HalfwayPageNybbles;\n2P transposePlayers() -> 'timeUp' | 'retry' | 'gameOver'"]
    PlayCheck -- "Active Gameplay" --> StepAttempt["stepAttempt() -> AreaAttempt.step()\nAward 100-coin & popup 1-UPs;\ncollect Square1 / Square2 / Noise / Music cues\nCheck World 8-4 victory -> unlock World Select"]

    TitleMode --> EstOverrun
    Preload --> EstOverrun
    TimeUp --> EstOverrun
    GameOver --> EstOverrun
    NextLevel --> EstOverrun
    SubArea --> EstOverrun
    LoseLife --> EstOverrun
    StepAttempt --> EstOverrun

    EstOverrun["Compute attempt.estimatedNmiOverran\n(when playing & unpaused)"] --> AudioPass["GameAudio.step(cues, attempt, paused)"]
    AudioPass --> MusicGates["attempt.resolveMusicGates(audio.eventMusicActive)\n(unlocks lifeLossReady & castle 'areaReady' on next tick)"]
```

---

### 3. Single-Frame Gameplay Execution (`AreaAttempt.step`)

Within an active level, [`AreaAttempt.step`](./src/areaAttempt.ts#L846) executes subsystems in the exact subroutine order of SMB1's `GameCoreRoutine` (`UpdScrollVar` → `PlayerCtrlRoutine` → `ScrollHandler` → `ProcFireball_Bubble` → `EnemiesAndLoopsCore` → `PowerUpObjHandler` → `FloateyNumbersRoutine` → `BlockObjectsCore` → `MiscObjectsCore` → `ProcessCannons` → `ProcessWhirlpools` → `FlagpoleRoutine` → `RunGameTimer` → `ColorRotation` → `AreaParserTaskControl`).

Preserving this exact order is critical for hardware accuracy: for example, player fireballs test against **the previous frame's** screen-relative enemy bounding boxes ([`hitByFireball`](./src/enemies.ts#L1068)) *before* `EnemiesAndLoopsCore` updates enemy positions for the current frame, and `ProcessWhirlpools` pulls Mario downward *after* his sprite Y has already been staged for rendering.

```mermaid
flowchart TD
    Start["AreaAttempt.step(buttons, intervalPhase, phase)\nsrc/areaAttempt.ts"] --> Timers["Tick BlockObjects, Slot-5 PowerUp/Bowser,\nCastleFlag, and Mario interval/frame timers"]

    Timers --> CastleEnd{"castleEndTask !== undefined?"}
    CastleEnd -- "Yes" --> StepCastle["stepCastleEnd() — src/areaAttempt.ts\n• bridgeCollapse: drop bridge tiles & Bowser\n• setupVictory -> victoryWalk (forced scroll)\n• victoryMessages (Retainer / Princess beats)\n• endWorld -> advance world or World 8 clear"]

    CastleEnd -- "No" --> PlayerPhase["Player & Entrance Control\n• Scripted entrances (drop, pipe rise, vine climb, side pipe)\n• MarioPlayer.step() — physics, ScrollHandler callback,\n  head/foot/side BlockBuffer probes, coin/axe/pipe/flagpole hits"]

    PlayerPhase --> EarlyExit{"Axe contact / Pipe complete /\nCastle areaReady / Cloud exit?"}
    EarlyExit -- "Yes" --> EarlyReturn["Stage transition sprite upload,\nhide fireballs if needed, return music cue"]

    EarlyExit -- "No" --> Projectiles["FireballSystem.step() — 2 slots, even-frame hitByFireball()\nMarioPlayer.finishWalkAnimation()\nAirBubbles.step() — 3 slots (water areas)"]

    Projectiles --> Enemies["EnemySystem.step() — slots 0..5\n• Move platforms (returns platformDisplacement carry)\n• Enemy BG/pair/player collisions & stream spawning\n• OrdinaryPowerUpSlot alias dispatch if present"]

    Enemies --> Slot5["Slot-5 PowerUpSlot Pass (if not dispatched via alias)\n• PowerUpSlot.step() & PowerUpSlot.collect()\n• PowerUpSlot.stepScorePopup()"]

    Slot5 --> LateActors["Player swim/throw artwork + Late Actor Loops:\n• BlockObjects.step() (restore metatile, bounce block, brick chunks)\n• MiscObjects.step() (9 slots: hammers & jumping coins)\n• EnemySystem.stepCannons() (slots 0..2 Bullet Bills)\n• processWhirlpools() (water pull after player draw Y)\n• Flagpole.step() (flag descent & score rise)"]

    LateActors --> TailTasks["Frame Tail:\n• runGameTimer() (24-tick countdown, warning @ 100, time-up)\n• ColorRotatePalette write if (phase & 7) == 0 & VRAM_Buffer1 allows\n• Queue StarPower / Death / Timer music cues\n• AreaColumnStream.step(scrollAmount, !hasPendingRemoval)"]
```

---

### 4. Enemy Slot Dispatch, Stream Spawning & Slot-5 Aliasing (`EnemySystem`)

[`EnemySystem`](./src/enemies.ts#L144) manages **6 object slots**: five ordinary slots (`0..4`) and special slot `5` (`ORDINARY_ENEMY_SLOTS`, `$05` in RAM). On original hardware, power-ups, climbing vines, jumpsprings, the end-of-level flagpole, castle star flags, fireworks, frenzy actors, and linked duplicate halves (Bowser's rear half and Long Firebar's outer segments) can contend for, overwrite, or alias slot `5`, inheriting residual X/Y speeds, fractional accumulators, timers, and floating score popups.

```mermaid
flowchart TD
    LoopStart["EnemySystem.stepSlots(slot = 0 .. slotLimit - 1)\nsrc/enemies.ts"] --> PreCount["estimateEnemySlotCounts() — src/enemyActors/slotEstimate.ts"]
    PreCount --> CheckLink{"Slot 5 high-bit\nduplicate link ($80 | front)?"}
    CheckLink -- "Yes" --> ResolveLink["Follow frontSlot link:\nrelease Bowser rear / Jumpspring if front retired,\nor stage linked Bowser score"] --> PostCount

    CheckLink -- "No" --> IsEmpty{"slots[slot] === undefined?"}
    IsEmpty -- "Yes (canLoadEnemies)" --> LoopCheck["Optional Castle Maze checkAreaLoop() rewind\n(Worlds 4-4, 7-4, 8-4)"]
    LoopCheck --> Spawn["spawnFromStreamSlot() — src/enemies.ts\n1. loadQueuedFrenzy() if queued by area parser\n2. EnemyDataStream.take(screenRightX)\n3. Spawn actor / group / sub-area entrance,\n   or run spawnFrenzyFallback() on $ff / ahead-of-view"] --> PostCount

    IsEmpty -- "No (Occupied)" --> Dispatch{"Actor Type in slots[slot]"}

    Dispatch -- "OrdinaryPowerUpSlot" --> AliasPwr["dispatchOrdinaryPowerUp() into PowerUpSlot\n(aliases Koopa / Spring / Vine / CastleFlag / Firework\nin slot 5, then breaks enemy loop with X=5)"] --> PostCount
    Dispatch -- "BowserEnemy / OccupiedBowserRear" --> BowserStep["Patrol, jump, flame breath, disguise drop,\nprocessBowserPair() front+rear OAM & hitboxes"] --> PostCount
    Dispatch -- "FirebarEnemy" --> FirebarStep["13-bit spin angle update, 5 or 11 fireball segments,\nnearFirebarPoint() player hit test"] --> PostCount
    Dispatch -- "Platforms / Lifts /\nJumpspring / Vine" --> PlatStep["BalanceLift pair physics & rope VRAM writes,\nSmall/Large lifts, Drop/Right/Oscillating/Horizontal,\nJumpspring compression, Vine growth & blockBuffer write"] --> PostCount
    Dispatch -- "Ranged / Aquatic /\nNormal / Winged" --> NormStep["1. Project screenX & stage EnemySprite + OAM bank Y\n2. Save screen-relative box for next frame's fireballs\n3. Check BlockBuffer terrain (struck blocks, ledges, walls)\n4. Odd frame: checkEnemyContacts() against slots 0..slot-1\n5. Even frame: checkPlayerContact() (stomp / kick / damage / Star)\n6. Advance fixed-point kinematics & trim offscreen"] --> PostCount

    PostCount["accountPostStepSlotCounts() &\nfinishSlot() -> composeScorePopup()"]
```

---

### 5. PPU VRAM Upload, OAM Scanline Evaluation & Web Audio Pipeline

#### Video & OAM Compositing

- **VRAM Buffer Contention**: During gameplay, [`AreaAttempt.upload`](./src/areaAttempt.ts#L760) arbitrates between **Buffer 2** (priority coin metatile erasures and [`AreaColumnStream.upload`](./src/areaScroll.ts#L41) column/attribute writes) and **Buffer 1** ([`VramBuffer1Budget`](./src/vramBuffer1Budget.ts#L6): bumped/restored block metatiles, balance-platform rope updates, HUD score/coin/timer digits, Mario's fiery palette swap, and `ColorRotation` when offset `< 0x31`).
- **Framebuffer & HUD Split**: [`FrameRenderer`](./src/frameRenderer.ts#L82) composites background, HUD, and sprites in a reusable `Uint8ClampedArray` framebuffer through its `Uint32Array` view, then uploads the complete frame once through a [`FrameSink`](./src/frameSink.ts): a WebGL texture + nearest-neighbor fullscreen quad by default, with a 2D `putImageData` fallback when WebGL is unavailable. The rasterizer itself is unchanged, so the upload path cannot affect TAS parity. [`renderBackgroundInto`](./src/backgroundRenderer.ts#L279) scrolls the 64-tile-wide dual [`Nametable`](./src/nametableModel.ts#L18) below the fixed four-row status bar, matching SMB1's Sprite-0 hit scroll split.
- **OAM Scanline Limit & Priority**: [`FrameRenderer.renderPlayfield`](./src/frameRenderer.ts#L235) collects active 8×8 sprites' OAM byte offsets and Y positions in reusable buffers for [`evaluatePackedSpriteScanlines`](./src/spriteEvaluation.ts#L23), which admits at most 8 sprites per scanline by default, in ascending OAM order starting with `SPRITE_ZERO_ENTRY`. Surviving layers are painted back-to-front by [`paintSpriteLayers`](./src/spriteRenderer.ts#L34), while [`occludeFramebufferSpritePixel`](./src/backgroundRenderer.ts#L45) restores opaque background pixels when a background-priority front sprite masks a lower-priority sprite.

```mermaid
flowchart LR
    subgraph VBlank["NMI Start: VRAM & OAM Upload (src/areaAttempt.ts)"]
        BufCheck{"Buffer 2 needed?\n(coin removal or\ncolumn stream)"}
        BufCheck -- "Yes" --> Buf2["Apply Nametable column/coin\nupdates (Buffer 1 deferred)"]
        BufCheck -- "No" --> Buf1["Apply platform ropes, block tiles,\nHUD digits, player palette,\nand BG Palette 3 rotation"]
        SnapOAM["Snapshot shuffled OAM offsets,\nsurviving score popups & sprites"]
    end

    subgraph PPU["Canvas Compositor (src/frameRenderer.ts)"]
        BG["renderBackground()\nScrolled 64x30 Nametable +\nFixed 4-row HUD Overlay"]
        Eval["evaluateSpriteScanlines()\nAdmit <= 8 sprites/scanline\nin ascending OAM order"]
        Layers["paintSpriteLayers()\nSort descending OAM offset +\nrestoreOccludedBackground()"]
        Mario["Render Mario Pose\n(Small / Big / Swim / Climb / Killed)"]
        BG --> Eval --> Layers --> Mario
    end

    subgraph APU["SoundEngine (src/gameAudio.ts)"]
        Seq["MusicSequencer.step()\nArea / Event Music Streams"]
        Voices["Synthesize & Schedule Voices:\nPulse 1, Pulse 2, Triangle,\n15-bit LFSR Noise"]
        Seq --> Voices
    end

    VBlank --> PPU
```

---

## Hardware-Fidelity Subsystems in Detail

| Subsystem | NES Disassembly Counterpart | Key Implementation Details & Source Links |
| :--- | :--- | :--- |
| **Player Physics & Collision** | `PlayerCtrlRoutine`, `PlayerBGCollision` | Sub-pixel 8.8 fixed-point speed/force accumulators ([`physics.ts`](./src/constants/physics.ts)), speed-tiered jump/fall gravity curves, skidding, crouch-sliding, climbable vine/flagpole snapping, and head/foot/side probes in [`MarioPlayer`](./src/player.ts#L100). |
| **Streaming Level Parser** | `AreaParserCore`, `AreaParserTasks` | Decodes 2-byte headers ([`decodeAreaHeader`](./src/areaParser.ts#L52)), background/foreground scenery, terrain bitmasks, and 47 object handlers ([`createAreaColumnParser`](./src/areaParser.ts#L795)) across an 8-task cycle ([`AreaParserTaskHandler`](./src/areaParserTasks.ts#L11)) triggered every 32 scrolled pixels ([`AreaColumnStream`](./src/areaScroll.ts#L15)). |
| **Rolling Collision Buffer** | `BlockBuffer_1` / `BlockBuffer_2` (`$0500–$069f`) | Two 16×13 metatile pages aliased every 32 world columns. Byte-offset probes can cross banks and reach the live column index and raw metatiles at `$06a0–$06ad`. |
| **Interactive Blocks** | `BlockObjectsCore`, `BlockObjMT_Updater` | Two-slot bumped `?`/brick blocks, multi-coin brick timers, 4-piece reflected brick-shatter arcs, coin-above collection, and slot-1-first deferred metatile restoration in [`BlockObjects`](./src/blockObjects.ts#L143). |
| **Slot-5 Power-Ups & Aliasing** | `PowerUpObjHandler`, `SetupPowerUp` | Rising/walking mushrooms, blinking Fire Flowers, bouncing Super Stars, 1-UPs, and full state/motion/popup aliasing when ordinary slots or special objects share slot 5 in [`PowerUpSlot`](./src/powerUps.ts#L177). |
| **NMI Lag-Frame Estimator** | Post-Sprite-0 NMI Cycle Budget | Subsystem steps emit hardware work counts (`FireballEstimateCounts`, `EnemyEstimateCounts`, `MiscEstimateCounts`, `CannonEstimateCounts`), priced against a ~23,810-cycle budget in [`computeNmiEstimateBreakdown`](./src/nmiEstimate.ts#L537) to drop lag NMIs identically to real hardware. |
| **APU Sound & Music** | `SoundEngine`, `ProcessMusicQueue` | Sample-accurate Pulse 1/2 (duty, quarter-frame envelope, hardware sweep muting), 32-step Triangle with linear counter gate, and 15-bit LFSR Noise in [`GameAudio`](./src/gameAudio.ts#L381) + [`MusicSequencer`](./src/musicSequencer.ts#L40). |
| **TAS Movies & Quicksaves** | External Emulator / Harness | Auto-detects FCEUX `.fm2` ([`fm2.ts`](./src/fm2.ts)) and BizHawk `.bk2` ZIP archives ([`bk2.ts`](./src/bk2.ts)), modeling emulator-specific boot frames (6 QuickNES, 7 NesHawk/NewPPU, 8 FCEUX Old PPU) in [`movieBootFrames`](./src/movie.ts#L23), plus RLE input-replay saves in [`quicksave.ts`](./src/quicksave.ts). |

---

## Glitches & NES Compatibility

This port reimplements the game engine rather than running the original program on an emulated 6502. Glitches that follow from the modeled collision, scrolling, and object rules can still work. The port reproduces specific memory quirks, but it does not emulate a general NES address space: out-of-range lookups see neighboring bytes only where that behavior is explicitly modeled.

**Collision probe spillover:** Byte-offset probes can cross the two collision banks into the live level parser's column index and raw metatile staging buffer. The port also maps the nearby hammer-owner and contact bytes, last jumping-coin slot, coin-brick timer flag, secondary hard-mode flag, active and queued enemy frenzy bytes, fireball launch counter, and last duplicate-enemy slot. Staged checks show Stars turning after a coin spawns or bouncing on an active frenzy byte. These setups verify the probe behavior, not that every alias can be triggered with controller input in a stock level. When a mushroom reads a fireball counter of `$23`, it treats it as a struck block and clears the counter, changing which slot the next shot uses. Other addresses beyond the banks are not modeled.

**Verified in the port:** The bundled [warped TAS](./movies/SMB1-45403-updated.fm2) wall-jumps in World 8-2, clips into the flagpole base in World 1-1 to finish without lowering the flag, and uses the 4-2 wrong warp: a pipe takes Mario to the vine's Warp Zone because scrolling hasn't replaced the vine's destination yet.

**4-2 vine teleport:** A staged check in the real level confirmed that grabbing the leftover vine collision tile at the extreme left can put Mario at the right edge. This comes from the [vine snap's 8-bit position and page adjustment](./src/player.ts#L586), not from a read outside the collision buffer. Moving the camera even one pixel can leave Mario offscreen instead.

**Left + Right and moonwalking:** Holding both directions is not neutral: when both are allowed, the ground movement code applies rightward acceleration. Mario can keep moving right after a rightward approach, but brakes and may creep right after a leftward approach. In a land jump, Mario can steer while keeping his old facing; a pipe wall can also mask the direction into the pipe. Held-input comparisons matched Mesen on flat ground, in jumps, and against the first pipe. The [moonwalk movie](./movies/Super%20Mario%20Bros.%20Moonwalk.fm2) shows a separate effect after both buttons are released: Mario oscillates between adjacent pixels and the rightward nudges scroll the camera. This lets a TAS shift the screen without walking Mario forward, for example to line up a pipe or change which objects are loaded.

**World 1-2 wall clip and Minus World:** The bundled [Minus World movie](./movies/Super%20Mario%20Bros.%20Minus%20World.fm2) branches from flamexx's [4-2 playaround](./movies/4-2%20playaround.fm2). It clips through the wall in 1-2 and takes the leftmost pipe before the Warp Zone sign appears, ending in playable [Minus World](https://tasvideos.org/GameResources/NES/SuperMarioBros#MinusWorldSmb1). The underwater exit loops back into `-1` without resetting the clock. The early middle pipe still takes Mario to World 5-1.

**Small Fire Mario / negative mushroom:** The [Small Fire Mario movie](./movies/Super%20Mario%20Bros.%20Small%20Fire%20Mario.fm2) branches from [smb1 playaround2](./movies/smb1%20playaround2.fm2) and demonstrates the [NES castle glitch](https://tasvideos.org/GameResources/NES/SuperMarioBros#SmallFieryMarioNegativeMushroom) with controller inputs only. A Bowser hit during bridge collapse clears Mario's power-up status without shrinking him. In World 2-1 the mushroom makes him small but gives him Super status, and the Fire Flower lets him throw fireballs with a small hitbox. The port's regression replays the whole movie from power-on, and Mesen confirms the branch ends with small size, Fire status, and one fireball thrown.

**Shell chains and extra lives:** The port awards [1-Ups for long shell chains](./scripts/tests/collisions.ts#L544). A staged World 3-1 staircase setup reproduced consecutive shell bounces, but the full infinite 1-Up loop was not verified. The NES life-counter overflow does not carry over: in a staged check, a chain 1-Up raised the count from 255 to 256, and losing a life left 255 and let Mario retry.

**Crash behavior:** The bundled [crash movie](./movies/Super_Mario_Bros_crash_1105f.bk2) loads and plays, but the port stays in gameplay instead of reproducing the crash.

**Inputs and movies:** Keyboard and movie inputs can send Left + Right together, unlike a stock NES D-pad; emulator settings may allow or filter these inputs. One [tested vine quirk](./scripts/tests/gameMechanics.ts#L1899) uses both directions to make Mario's facing byte zero; the port explicitly models the nearby ROM table bytes that this would select on the NES. Movies that start from emulator savestates are not supported. For example, the [BizHawk wall-jump movie](./movies/SMB_walljump_Bizhawk.bk2) is rejected because of its starting state, not because wall jumps are missing.

---

## Testing, TAS Movie Verification & Lag-Model Tooling

### Unit & Integration Test Suite

The test suite in [`scripts/test.ts`](./scripts/test.ts) (organized into 13 domain modules under [`scripts/tests/`](./scripts/tests)) covers physics, collisions, rendering, OAM priority, slot-5 aliasing, Bowser/castle loops, pipes/warps, audio synthesis, quicksaves, and full TAS replays:

```bash
# Run the entire test suite (auto-loads www/smb.nes, or pass --rom /path/to/smb.nes)
npx tsx scripts/test.ts

# Run an individual test module
npx tsx scripts/tests/collisions.ts
npx tsx scripts/tests/oamSlotFive.ts
npx tsx scripts/tests/romMoviesAndSaves.ts
```

### Full TAS Movie Replay Verification

[`scripts/compare/verify_movies.sh`](./scripts/compare/verify_movies.sh) replays every `.fm2` and `.bk2` movie in [`movies/`](./movies) from power-on through `WorldOneGame` + `GameAudio` and prints frame counts, boot offsets, dropped lag frames, final world/stage, Mario coordinates, lives, and score:

```bash
bash scripts/compare/verify_movies.sh
```

With `mesen-agent` installed, replay the Minus World movie from the repository root and check the world and level bytes for `2300`. The Lua replay helper accepts a text FM2 with one controller and no reset or power commands. To replay the moonwalk instead, set `MESEN_FM2='movies/Super Mario Bros. Moonwalk.fm2'` and use `--frames 431`.

```bash
mesen-agent www/smb.nes --lua scripts/compare/verify_minus_world.lua --lua-allow-io \
  --frames 4038 --timeout 105 --read-memory cpu:0x075f:2
```

### Reference Comparison & NMI Estimator Scripts

[`scripts/compare/`](./scripts/compare) also includes research and calibration utilities used to align frame-by-frame state and lag-frame margins against Mesen / BizHawk / FCEUX traces:

- [`compare_run.ts`](./scripts/compare/compare_run.ts) / [`replay_check.ts`](./scripts/compare/replay_check.ts) / [`dump_state.ts`](./scripts/compare/dump_state.ts): Frame-by-frame RAM/state comparison against reference emulator checkpoints.
- [`lag_fitness.ts`](./scripts/compare/lag_fitness.ts) / [`margin_report.ts`](./scripts/compare/margin_report.ts) / [`debug_estimate.ts`](./scripts/compare/debug_estimate.ts): Evaluates [`NmiEstimateParams`](./src/nmiEstimate.ts#L17) cycle margins across all TAS movies.
- [`evolve.ts`](./scripts/compare/evolve.ts) / [`hill_climb.ts`](./scripts/compare/hill_climb.ts): Evolutionary and coordinate-ascent optimizers for calibrating `DEFAULT_NMI_ESTIMATE_PARAMS`.

