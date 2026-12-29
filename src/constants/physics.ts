/**
 * Player physics lookup tables (jump, fall, speed, friction, climbing),
 * populated at startup from PRG-ROM ($b424-$b44f).
 */

export const JumpMForceData = new Uint8Array(7)
export const FallMForceData = new Uint8Array(7)
export const PlayerYSpdData = new Uint8Array(7)
export const InitMForceData = new Uint8Array(7)
export const MaxLeftXSpdData = new Uint8Array(3)
export const MaxRightXSpdData = new Uint8Array(4)
export const FrictionData = new Uint8Array(3)
export const Climb_Y_SpeedData = new Uint8Array(3)
export const Climb_Y_MForceData = new Uint8Array(3)

export function loadPhysicsData(prgRom: Uint8Array): void {
  JumpMForceData.set(prgRom.subarray(0x3424, 0x342b))
  FallMForceData.set(prgRom.subarray(0x342b, 0x3432))
  PlayerYSpdData.set(prgRom.subarray(0x3432, 0x3439))
  InitMForceData.set(prgRom.subarray(0x3439, 0x3440))
  MaxLeftXSpdData.set(prgRom.subarray(0x3440, 0x3443))
  MaxRightXSpdData.set(prgRom.subarray(0x3443, 0x3447))
  FrictionData.set(prgRom.subarray(0x3447, 0x344a))
  Climb_Y_SpeedData.set(prgRom.subarray(0x344a, 0x344d))
  Climb_Y_MForceData.set(prgRom.subarray(0x344d, 0x3450))
}

