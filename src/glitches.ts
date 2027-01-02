/**
 * Runtime toggles for modeled NES SMB1 glitches and engine quirks/limitations.
 * All toggles default to enabled so stock gameplay, TAS replays, and unit tests
 * preserve NES behavior out of the box.
 */
export interface GlitchToggles {
  collisionProbeSpillover: boolean
  vineTeleport: boolean
  moonwalking: boolean
  minusWorld: boolean
  smallFireMario: boolean
  wallJumps: boolean
  flagpoleGlitch: boolean
  alternatingFrameCollisions: boolean
  frameRule21: boolean
  vramBufferContention: boolean
  nmiLagFrames: boolean
}

export const DEFAULT_GLITCH_TOGGLES: Readonly<GlitchToggles> = {
  collisionProbeSpillover: true,
  vineTeleport: true,
  moonwalking: true,
  minusWorld: true,
  smallFireMario: true,
  wallJumps: true,
  flagpoleGlitch: true,
  alternatingFrameCollisions: true,
  frameRule21: true,
  vramBufferContention: true,
  nmiLagFrames: true,
}

export function createGlitchToggles(overrides?: Partial<GlitchToggles>): GlitchToggles {
  return { ...DEFAULT_GLITCH_TOGGLES, ...overrides }
}
