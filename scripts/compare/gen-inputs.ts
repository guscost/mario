import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { parseMovieFile } from '../../src/movie'
import { A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Select_Button, Start_Button, Up_Dir } from '../../src/constants/gameConstants'

async function main(): Promise<void> {
  const outDir = process.argv[2] ?? path.resolve(__dirname, 'out')
  const fm2Path = process.argv[3] ?? path.resolve(__dirname, '../../smb_all items, rta rule_NTA2008.fm2')
  const romPath = process.argv[4] ?? path.resolve(__dirname, '../../www/smb.nes')
  fs.mkdirSync(outDir, { recursive: true })
  loadRomData(new Uint8Array(fs.readFileSync(romPath)))
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(fm2Path)), path.basename(fm2Path))
  const chars: Array<[number, string]> = [
    [Right_Dir, 'R'], [Left_Dir, 'L'], [Down_Dir, 'D'], [Up_Dir, 'U'],
    [Start_Button, 'T'], [Select_Button, 'S'], [B_Button, 'B'], [A_Button, 'A'],
  ]
  const lines = ['return {']
  for (let i = 0; i < movie.frames.length; i++) {
    const f = movie.frames[i]
    const s = chars.filter(([bit]) => (f.buttons & bit) !== 0).map(([, ch]) => ch).join('')
    lines.push(`  [${i + 1}] = "${s}",`)
  }
  lines.push('}')
  fs.writeFileSync(path.join(outDir, 'inputs.lua'), lines.join('\n') + '\n')
  console.log(`wrote ${movie.frames.length} inputs to ${outDir}/inputs.lua`)

}
main()