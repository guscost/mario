import fs from 'node:fs'
import path from 'node:path'

const outDir = process.argv[2] ?? path.resolve(__dirname, 'out')
const maxFrames = process.argv[3] ? Number(process.argv[3]) : Infinity
const cols = ['frame', 'operMode', 'operTask', 'frameCounter', 'interval', 'prng', 'world', 'area', 'level', 'lives', 'score', 'coins', 'time', 'playerX', 'playerY', 'playerXSpeed', 'playerYSpeed', 'playerXMF', 'playerYMF', 'scrollX', 'scroll32']
for (let slot = 0; slot < 6; slot++) cols.push(`enemy${slot}X`, `enemy${slot}Y`, `enemy${slot}Speed`, `enemy${slot}State`, `enemy${slot}Id`)
function load(name: string): Map<number, string[]> {
  const rows = new Map<number, string[]>()
  const text = fs.readFileSync(path.join(outDir, name), 'utf8').trim().split('\n')
  for (const line of text.slice(1)) {
    const parts = line.split(',')
    rows.set(Number(parts[0]), parts)
  }
  return rows
}
const mesen = load('mesen.csv')
const port = load('port.csv')
const firstDiff = new Map<string, { frame: number; mesen: string; port: string }>()
let compared = 0
for (const [frame, m] of mesen) {
  if (frame > maxFrames) break
  const p = port.get(frame)
  if (!p) { console.log(`frame ${frame}: missing in port`); break }
  compared++
  for (let i = 0; i < cols.length; i++) {
    if (m[i] !== p[i] && !firstDiff.has(cols[i])) firstDiff.set(cols[i], { frame, mesen: m[i], port: p[i] })
  }
}
console.log(`compared ${compared} frames (mesen ${mesen.size}, port ${port.size})`)
for (const [col, d] of firstDiff) console.log(`first ${col} diff @ frame ${d.frame}: mesen=${d.mesen} port=${d.port}`)
if (firstDiff.size === 0) console.log('ALL MATCH')
