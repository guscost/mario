/**
 * Runtime toggles for modeled NES SMB1 glitches. All glitches default to enabled
 * so stock gameplay, TAS replays, and unit tests preserve NES behavior out of the box.
 */
export interface GlitchToggles {
  collisionProbeSpillover: boolean
  vineTeleport: boolean
  moonwalking: boolean
  minusWorld: boolean
  smallFireMario: boolean
}

export const DEFAULT_GLITCH_TOGGLES: Readonly<GlitchToggles> = {
  collisionProbeSpillover: true,
  vineTeleport: true,
  moonwalking: true,
  minusWorld: true,
  smallFireMario: true,
}

export function createGlitchToggles(overrides?: Partial<GlitchToggles>): GlitchToggles {
  return { ...DEFAULT_GLITCH_TOGGLES, ...overrides }
}
