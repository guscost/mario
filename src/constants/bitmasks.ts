/**
 * Sound effect and music system bitmask flags
 * Auto-extracted from SMBDIS_ASM.txt.
 */

export const Sfx_SmallJump = 0x80
export const Sfx_Flagpole = 0x40
export const Sfx_Fireball = 0x20
export const Sfx_PipeDown_Injury = 0x10
export const Sfx_EnemySmack = 0x08
export const Sfx_EnemyStomp = 0x04
export const Sfx_Bump = 0x02
export const Sfx_BigJump = 0x01
export type SquareOneCue = typeof Sfx_SmallJump | typeof Sfx_BigJump | typeof Sfx_Bump
  | typeof Sfx_Fireball | typeof Sfx_EnemyStomp | typeof Sfx_EnemySmack | typeof Sfx_Flagpole
  | typeof Sfx_PipeDown_Injury
export const Sfx_BowserFall = 0x80
export const Sfx_ExtraLife = 0x40
export const Sfx_PowerUpGrab = 0x20
export const Sfx_TimerTick = 0x10
export const Sfx_Blast = 0x08
export const Sfx_GrowVine = 0x04
export const Sfx_GrowPowerUp = 0x02
export const Sfx_CoinGrab = 0x01
export type SquareTwoCue = typeof Sfx_CoinGrab | typeof Sfx_GrowPowerUp | typeof Sfx_PowerUpGrab | typeof Sfx_ExtraLife
  | typeof Sfx_TimerTick | typeof Sfx_Blast | typeof Sfx_BowserFall | typeof Sfx_GrowVine

export const Sfx_BowserFlame = 0x02
export const Sfx_BrickShatter = 0x01
export type NoiseCue = typeof Sfx_BrickShatter | typeof Sfx_BowserFlame

export interface GameSoundCues {
  squareOne?: SquareOneCue
  squareTwo?: SquareTwoCue
  noise?: NoiseCue
  areaMusic?: AreaMusicTrack | typeof Silence
  eventMusic?: EventMusicTrack
  holdAreaMusic?: true
  queueForNextSoundPass?: true
}

export const Silence = 0x80
export const StarPowerMusic = 0x40
export const PipeIntroMusic = 0x20
export const CloudMusic = 0x10
export const CastleMusic = 0x08
export const UndergroundMusic = 0x04
export const WaterMusic = 0x02
export const GroundMusic = 0x01
export type AreaMusicTrack = typeof GroundMusic | typeof WaterMusic | typeof UndergroundMusic
  | typeof CastleMusic | typeof CloudMusic | typeof PipeIntroMusic | typeof StarPowerMusic

export const TimeRunningOutMusic = 0x40
export const EndOfLevelMusic = 0x20
export const AltGameOverMusic = 0x10
export const EndOfCastleMusic = 0x08
export const VictoryMusic = 0x04
export const GameOverMusic = 0x02
export const DeathMusic = 0x01
export type EventMusicTrack = typeof DeathMusic | typeof GameOverMusic | typeof VictoryMusic
  | typeof EndOfCastleMusic | typeof AltGameOverMusic | typeof EndOfLevelMusic | typeof TimeRunningOutMusic | typeof Silence
