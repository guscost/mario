import { isZipArchive, parseBk2File, type Bk2Frame, type Bk2Movie } from './bk2'
import { isFm2Content, parseFm2File } from './fm2'

export type MovieFrame = Bk2Frame
export type Movie = Bk2Movie

export async function parseMovieFile(bytes: Uint8Array, fileName?: string): Promise<Movie> {
  if (isZipArchive(bytes)) {
    return parseBk2File(bytes)
  }

  const lowerName = fileName?.toLowerCase() ?? ''
  if (lowerName.endsWith('.fm2')) {
    return parseFm2File(bytes)
  }
  if (lowerName.endsWith('.bk2')) {
    return parseBk2File(bytes)
  }

  const text = new TextDecoder('utf-8').decode(bytes)
  if (text.includes('LogKey:') || text.includes('[Input]')) {
    return parseBk2File(bytes)
  }
  if (isFm2Content(bytes)) {
    return parseFm2File(bytes)
  }

  throw new Error('Unsupported movie file: expected a .bk2, .fm2, or Input Log.txt file.')
}
