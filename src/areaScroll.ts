/**
 * Horizontal camera scrolling and column-set streaming (`ScrollHandler` and
 * `AreaParserTaskControl` in `docs/SMBDIS_ASM.txt`): computes per-frame scroll
 * displacement from Mario's screen X and triggers a new 2-metatile column-set
 * task cycle every 32 scrolled pixels (`$20`).
 */
import type { AreaParserTaskHandler } from './areaParserTasks'
import type { Nametable } from './nametableModel'

export function getScrollAmount(previousSpriteX: number, displacement: number, sideCollisionTimer: number): number {
  if (previousSpriteX < 0x50 || displacement <= 0 || sideCollisionTimer !== 0) return 0
  return previousSpriteX < 0x70 && displacement > 1 ? displacement - 1 : displacement
}

export class AreaColumnStream {
  private scrollSinceSet = 0
  private preloadSetsRemaining = 12
  private _lastStepTask?: number

  constructor(private tasks: AreaParserTaskHandler, private nametable: Nametable) {}

  get lastStepTask(): number | undefined {
    return this._lastStepTask
  }

  /** True when the next parser task is due within one frame: the ASM's
   *  ScrollThirtyTwo reaches $20 one frame before this stream's scrollSinceSet
   *  does, so the task runs in the current NMI even though lastStepTask is
   *  still undefined. */
  get parserDue(): boolean {
    return this.tasks.remainingTasks === 0 && this.scrollSinceSet >= 0x1f
  }

  preload(): void {
    while (this.queuePreloadSet()) this.upload()
  }

  queuePreloadSet(): boolean {
    if (this.preloadSetsRemaining === 0) return false
    if (this.tasks.remainingTasks !== 0 || this.tasks.hasPendingVramUpdates) {
      throw new Error('Finish parser tasks and upload pending VRAM before queuing the next preload set')
    }
    // InitializeArea seeds ColumnSets with 11; startup runs through set zero.
    while (this.tasks.step() !== 0) { /* queue the full set before upload */ }
    this.preloadSetsRemaining--
    return true
  }

  upload(): boolean {
    const updates = this.tasks.takeVramUpdates()
    if (updates[0] === 0) return false
    this.nametable.applyVramUpdates(updates)
    return true
  }

  step(scrollAmount: number, runParser = true): void {
    this._lastStepTask = undefined
    this.scrollSinceSet += scrollAmount
    if (!runParser) return
    if (this.tasks.remainingTasks === 0) {
      if (this.scrollSinceSet < 0x20) return
      this.scrollSinceSet -= 0x20
    }
    this._lastStepTask = this.tasks.step()
  }
}
