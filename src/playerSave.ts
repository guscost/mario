/**
 * Per-player save blocks (docs/SMBDIS_ASM.txt `OnscreenPlayerInfo` /
 * `OffscreenPlayerInfo`, $075a-$0760 and $0761-$0767) and the
 * `TransposePlayers` swap performed on life loss and game over.
 */

export interface PlayerSave {
  lives: number
  halfwayPage: number
  levelNumber: number
  hidden1UpAvailable: boolean
  coins: number
  score: number
  worldNumber: number
  areaNumber: number
}

export function createPlayerSave(worldNumber: number, areaNumber: number): PlayerSave {
  return {
    lives: 3, halfwayPage: 0, levelNumber: 0, hidden1UpAvailable: true,
    coins: 0, score: 0, worldNumber, areaNumber,
  }
}

/**
 * TransposePlayers: in a 2-player game, if the offscreen player still has
 * lives, swap the two save blocks and flip CurrentPlayer. Returns true when
 * another player can take over (carry clear), false when the game is over.
 */
export function transposePlayers(
  numberOfPlayers: number, currentPlayer: number,
  onscreen: PlayerSave, offscreen: PlayerSave,
): { currentPlayer: number; swapped: boolean } {
  if (numberOfPlayers === 0 || (offscreen.lives & 0x80) !== 0) return { currentPlayer, swapped: false }
  const saved = { ...onscreen }
  Object.assign(onscreen, offscreen)
  Object.assign(offscreen, saved)
  return { currentPlayer: currentPlayer ^ 1, swapped: true }
}
