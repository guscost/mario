/**
 * Enemy and area-entrance stream reader (`ProcessEnemyData` in
 * `docs/SMBDIS_ASM.txt`): decodes 2-byte enemy/page/group records and 3-byte
 * pipe/vine sub-area entrance records ahead of the scrolling viewport.
 */
import { Goomba, GreenKoopa, Lakitu, PowerUpObject, Stop_Frenzy } from './constants/enemyIds'

export interface EnemyEntrance {
  kind: 'entrance'
  x: number
  areaPointer: number
  world: number
  page: number
}

export type EnemyRecord =
  | { kind: 'enemy'; id: number; x: number; y: number; hardOnly: boolean }
  | { kind: 'group'; id: number; x: number; y: number; count: number; hardOnly: boolean }
  | EnemyEntrance

export interface EnemyTakeOptions {
  specialSlot?: boolean
  secondaryHardMode?: boolean
  onLakituRejected?: () => void
  onPosition?: (x: number, y?: number) => void
}

export class EnemyDataStream {
  private offset = 0
  private page = 0
  private pageSelected = false

  constructor(private readonly bytes: Uint8Array) {}

  rewind(): void {
    this.offset = this.page = 0
    this.pageSelected = false
  }

  /** ProcessEnemyData: process at most one eligible record for this free slot. */
  take(
    screenRightX: number,
    onFrenzyFallback?: () => void,
    canSpawn?: (id: number, hardOnly: boolean) => boolean,
    { specialSlot = false, secondaryHardMode = false, onLakituRejected, onPosition }: EnemyTakeOptions = {},
  ): EnemyRecord | undefined {
    const extendedRight = (screenRightX + 0x30) & ~0x0f
    for (;;) {
      const first = this.bytes[this.offset]
      if (first === 0xff) {
        onFrenzyFallback?.()
        return
      }
      const row = first & 0x0f
      const length = row === 0x0e ? 3 : 2
      if (this.offset + length > this.bytes.length) {
        throw new RangeError(`Truncated enemy stream at byte ${this.offset}`)
      }

      const second = this.bytes[this.offset + 1]
      const id = second & 0x3f
      if (specialSlot && row !== 0x0e && id !== PowerUpObject) return
      const nextPage = !this.pageSelected && (second & 0x80) !== 0
      if (row === 0x0f && !this.pageSelected && !nextPage) {
        this.page = second & 0x3f
        this.pageSelected = true
        this.offset += 2
        continue
      }

      if (nextPage) {
        this.page = (this.page + 1) & 0xff
        this.pageSelected = true
      }
      const x = this.page * 0x100 + (first & 0xf0)
      const y = row << 4
      onPosition?.(x, x >= screenRightX && x <= extendedRight ? y : undefined)
      if (x > extendedRight) {
        onFrenzyFallback?.()
        return
      }

      const hardOnly = (second & 0x40) !== 0
      if (row !== 0x0e && x >= screenRightX && canSpawn && !canSpawn(id, hardOnly)) return

      const third = this.bytes[this.offset + 2]
      const rejectsLakitu = id === Lakitu && onLakituRejected !== undefined
      if (row !== 0x0e && x >= screenRightX && (id === Stop_Frenzy || rejectsLakitu) && (!hardOnly || secondaryHardMode)) {
        // EndFrenzy and KillLakitu clear the flag, so StrID skips Inc2B and preserves the page latch.
        if (rejectsLakitu) {
          onLakituRejected()
          return
        }
      } else {
        this.offset += length
        this.pageSelected = false
      }
      if (row === 0x0e) {
        return { kind: 'entrance', x, areaPointer: second, world: third >> 5, page: third & 0x1f }
      }
      if (x < screenRightX) return

      if (id >= 0x37 && id < 0x3f) {
        const group = id - 0x37
        return { kind: 'group', id: group < 4 ? Goomba : GreenKoopa, x,
          y: (group & 2) === 0 ? 0xb0 : 0x70, count: 2 + (group & 1), hardOnly }
      }
      return { kind: 'enemy', id, x, y, hardOnly }
    }
  }
}
