/**
 * Fixed-point object kinematics (`MoveObjectHorizontally`, `MoveD_EnemyVertically`,
 * `ImposeGravity`, `MovePlatformUpDown`, `MoveRedPTroopa` in `docs/SMBDIS_ASM.txt`).
 */
export interface HorizontalMotion {
  x: number
  xSpeed: number
  xPositionFraction: number
}

export interface VerticalMotion {
  y: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
}

export function signedByte(byte: number): number {
  return (byte << 24) >> 24
}

export function moveObjectHorizontally(object: HorizontalMotion, speed = object.xSpeed): void {
  const fraction = object.xPositionFraction + speed * 16
  object.x += fraction >> 8
  object.xPositionFraction = fraction & 0xff
}

export function moveHorizontalPatrol(
  object: HorizontalMotion & { primaryCounter: number; secondaryCounter: number },
  frame: number, maximumSpeed: number,
): void {
  if ((frame & 3) === 0) {
    const slowing = (object.primaryCounter & 1) !== 0
    if (object.secondaryCounter === (slowing ? 0 : maximumSpeed)) {
      object.primaryCounter = (object.primaryCounter + 1) & 0xff
    } else {
      object.secondaryCounter += slowing ? -1 : 1
    }
  }
  object.xSpeed = (object.primaryCounter & 2) !== 0 ? object.secondaryCounter : -object.secondaryCounter
  moveObjectHorizontally(object)
}

export function moveObjectVertically(object: VerticalMotion): void {
  const positionFraction = object.yPositionFraction + object.yMoveForce
  object.y += object.ySpeed + (positionFraction >> 8)
  object.yPositionFraction = positionFraction & 0xff
}

export function imposeGravity(object: VerticalMotion, force: number, maximumSpeed: number, upwardForce = 0): void {
  moveObjectVertically(object)
  const moveForce = object.yMoveForce + force
  object.ySpeed += moveForce >> 8
  object.yMoveForce = moveForce & 0xff
  if (object.ySpeed >= maximumSpeed && object.yMoveForce >= 0x80) {
    object.ySpeed = maximumSpeed
    object.yMoveForce = 0
  }

  if (upwardForce !== 0) {
    const moveForce = object.yMoveForce - upwardForce
    object.ySpeed += moveForce >> 8
    object.yMoveForce = moveForce & 0xff
    if (object.ySpeed < -maximumSpeed && object.yMoveForce < 0x80) {
      object.ySpeed = -maximumSpeed
      object.yMoveForce = 0xff
    }
  }
}

export function moveVerticalPatrol(
  object: VerticalMotion, frame: number, topY: number, centerY: number, force: number, maximumSpeed: number,
): void {
  const y = object.y & 0xff
  if (object.ySpeed === 0 && object.yMoveForce === 0) {
    object.yPositionFraction = 0
    if (y < topY) {
      if ((frame & 7) === 0) object.y++
      return
    }
  }
  imposeGravity(object, force, maximumSpeed, y >= centerY ? force * 2 : 0)
}
