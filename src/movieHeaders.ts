/**
 * Shared TAS movie types and case-insensitive header lookup utilities used by
 * `.fm2`, `.bk2`, and `MoviePlayer`.
 */

export interface MovieFrame {
  buttons: number
  buttons2: number
  power: boolean
  reset: boolean
}

export interface Movie {
  frames: MovieFrame[]
  header: Record<string, string>
}

export function getMovieHeaderValue(header: Record<string, string>, key: string): string | undefined {
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(header)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

export function getMovieHeaderInt(header: Record<string, string>, key: string): number | undefined {
  const value = getMovieHeaderValue(header, key)
  if (value === undefined) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isNaN(parsed) ? undefined : parsed
}

export function isTruthyMovieHeaderFlag(header: Record<string, string>, key: string): boolean {
  const value = getMovieHeaderValue(header, key)
  if (value === undefined) return false
  const normalized = value.trim().toLowerCase()
  return normalized === 'true' || normalized === '1'
}
