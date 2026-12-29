# Test Coverage TODOs

Gaps identified while splitting `scripts/test.ts` into categorized modules under `scripts/tests/`.

## Area & Level Rendering (`scripts/tests/areaRendering.ts`)

- [x] **`decodeAreaHeader` unit tests**: Cover every bitfield directly (`foregroundScenery` 0–3 vs `backgroundColorCtrl` 4–7, `playerEntranceCtrl`, `gameTimerSetting`, `terrainControl`, `backgroundScenery`, `areaStyle` 0–2 vs `cloudTypeOverride` for raw style 3).
- [x] **`renderSceneryTerrain` coverage**:
  - All 3 background scenery sets (clouds, mountains/bushes, trees/fences) across the 3-page modulo repeat cycle.
  - All 3 foreground scenery sets (underwater, castle wall, over-water/lava).
  - `cloudTypeOverride` terrain mask (`bits &= 0x08`) and cloud brick override (`0x88`).
  - World 8 water terrain override (`0x62` castle stone floor/ceiling) and underground bottom-floor override (`0x54` at rows 11–12).
- [x] **Area parser object handlers with sparse direct coverage**: `bridgeAt(6/7/9)`, `holeWater`, `questionBlockRowHigh`/`Low`, `pulleyRopeObject`, `endlessRope`, `flagBallsResidual`, `waterPipe`, `exitPipe`, and per-instance `staircaseControl`.
- [x] **`backgroundRenderer.ts` helpers**: Direct tests for `isBackgroundPixelOpaque` (negative/positive X wraparound, out-of-bounds Y) and `renderMetatileSprite` (transparency skip and palette lookup).
- [x] **`statusBarRenderer.ts` screens**:
  - `renderLifeScreen` (single-digit lives, `>= 10` crown-digit formatting, `TIME UP`, `GAME OVER` + `PRESS ENTER`, 2-player `MARIO`/`LUIGI` header).
  - `renderWorldSelect` text and attribute layout.
- [x] **`metatileResolver.ts` predicates**: Direct tests for `toBlockBufferMetatile`, `isSolidMetatileByte` (especially climbable exceptions `0x24`/`0x25`/`0x26`), `isCoinMetatile`, and `blocksEnemy`.
- [x] **`paletteModel.ts` edge cases**: `UndergroundPaletteData` and `WaterPaletteData` via `resolveAreaPalettes`, plus interaction when `areaStyle === 1` combines with non-zero `backgroundColorCtrl`.

## Sprite Rendering (`scripts/tests/areaRendering.ts`, `scripts/tests/enemies.ts`, `scripts/tests/bowser.ts`)

- [x] **`renderBowserDisguise`**: Test all 7 world disguises (Goomba, Green Koopa, Buzzy Beetle, Spiny, Lakitu, Bloober, Hammer Bro), including vertical flip and `mirrorRows` mirroring.
- [x] **`renderFlattenedGoomba` and `renderMarioSprite`**: Direct pixel/clipping/palette assertions.
- [x] **Bowser palette transition in castles**: End-to-end rendering check verifying Bowser's sprite palette changes from `CastlePaletteData` `sprite[1]` to `BowserPaletteData` once `AxeObj` is parsed.

## Game Mechanics & Core Utilities (`scripts/tests/gameMechanics.ts`)

- [x] **`objectMotion.ts`**: Direct unit tests for `signedByte`, `moveObjectHorizontally`, `moveHorizontalPatrol`, `moveObjectVertically`, `imposeGravity`, and `moveVerticalPatrol` (fixed-point carry/borrow and signed wraparound edge cases).
- [x] **`randomRegister.ts`**: Verify `createRandomRegister` and `advanceRandomRegister` 7-byte LFSR shift/feedback fidelity against SMB1's `PseudoRandomBitReg`.
- [x] **`gameText.ts`**: Direct tests for `gameTextTile` (digits, letters, punctuation, unmapped characters) and `writeWarpZone` nametable writes for all 3 warp groups (`4`, `5`, `6`).
- [x] **2-player mode edge cases**: Luigi's HUD name (`LUIGI`), alternating turns on death, and 2-player Game Over when only one player runs out of lives.
- [x] **World Select & Hard Mode**: Cycling worlds 1–8 with B-button debounce on the title screen and starting directly in selected worlds.

## Collisions & Physics (`scripts/tests/collisions.ts`)

- [x] **`boxesOverlap`**: Boundary tests for inclusive/exclusive edges, zero-width/inverted boxes, and byte-wrapped coordinates.
- [x] **`blockBuffer.ts`**: Direct tests for `isJumpspringMetatile`, 32-column rolling buffer wraparound, and out-of-range row reads/writes.
- [x] **Underwater combat & fireballs**: Fire Mario throwing fireballs underwater at Bloobers and Star Mario defeating underwater enemies without taking damage.
- [x] **Coin & power-up edge cases**: Collecting loose coins while crouching and swimming.

## Pipes, Warps & Transitions (`scripts/tests/pipesAndWarps.ts`)

- [x] **Water bonus rooms (`0x00` in Worlds 5-2 / 6-2)** and **Cloud bonus areas (`0x2b` day and `0x34` night)**: Area type, swimming, cloud override, and `BackgroundColorCtrl` resolution.
- [x] **Halfway-page checkpoints across all 8 worlds**: Verify `HalfwayPageNybbles` lookup and `AlterAreaAttributes` replay for 3-1, 6-1, and 7-1.

## Enemies & Platforms (`scripts/tests/enemies.ts`, `scripts/tests/platformsAndSprings.ts`)

- [x] **Enemy group spawns**: 2- and 3-enemy Goomba/Koopa groups at both row heights, including `PrimaryHardMode` Buzzy Beetle replacement.
- [ ] **Hard-mode switches**: Comprehensive checks of `PrimaryHardMode` and `SecondaryHardMode` behavior changes across Bullet Bill cannons, Hammer Bros, Bloobers, firebars, and platforms.
- [x] **`DropPlatform` and `RightMovingPlatform`**: Dedicated edge-case tests for jumping off and gliding across page boundaries.

## ROM Loading, Movies, Saves & Browser UI (`scripts/tests/romMoviesAndSaves.ts`)

- [ ] **Full-game all-items FM2 regression test**: Replay `smb_all items, rta rule_NTA2008.fm2` (72,250 frames, Worlds 1-1 through 8-4) as an integration/slow test verifying every area transition, palette state, and World 8-4 victory.
- [x] **`bk2.ts` helpers**: Direct tests for `parseBk2Header` and `isZipArchive` (corrupt ZIP headers, stored vs deflated entries, missing `Header.txt`).
- [x] **`fm2.ts` helpers**: Direct tests for `parseFm2Header` and `isFm2Content` (CRLF vs LF, comments, missing version, multi-port commands).
- [ ] **`quicksave.ts` edge cases**: Storage quota/write errors, mid-movie quicksave/restore, and power-on vs warm-boot quicksave serialization (`quicksaveStorageKey` is now covered).
- [ ] **Browser entrypoint (`src/index.ts`)**: Extract and test keyboard/numpad mapping, parameter clamping (`clampInt`/`clampFloat`), ROM upload error handling, and palette cache invalidation (`paletteKeyFor`) across area transitions, retries, and Bowser Axe palette loads.
