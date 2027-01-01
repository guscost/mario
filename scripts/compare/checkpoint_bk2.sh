#!/usr/bin/env bash
# Checkpoints a BizHawk .bk2 movie (or plain Input Log.txt) through Mesen,
# saving periodic .mss states and writing a per-frame mesen_run.tsv trace
# aligned to 1-based BK2 frame indices for compare_run.ts and lag_fitness.ts.
#
# Usage:
#   scripts/compare/checkpoint_bk2.sh [movie.bk2] [out_dir] [chunk_frames]
set -euo pipefail

BK2_PATH="${1:-movies/sullyrox-quicknes.bk2}"
if [ ! -f "$BK2_PATH" ]; then
  echo "Error: BK2 file not found: $BK2_PATH" >&2
  exit 1
fi

if [ -n "${2:-}" ]; then
  OUT_DIR="$2"
else
  base="$(basename "$BK2_PATH")"
  base="${base%.*}"
  slug="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/_/g; s/^_+//; s/_+$//')"
  OUT_DIR="/tmp/mesen_run_${slug}"
fi

CHUNK_SIZE="${3:-5000}"
ROM_PATH="${ROM_PATH:-www/smb.nes}"
MESEN_TIMEOUT="${MESEN_TIMEOUT:-180}"
MESEN_BIN="${MESEN_AGENT:-$(command -v mesen-agent || echo "$HOME/.local/bin/mesen-agent")}"

mkdir -p "$OUT_DIR"
NORM_INPUT="$OUT_DIR/bk2_inputs.txt"
META_FILE="$OUT_DIR/bk2_meta.env"
LUA_SCRIPT="$OUT_DIR/trace_chunk.lua"
TSV_OUT="$OUT_DIR/mesen_run.tsv"

# Extract Header.txt + Input Log.txt, validate savestate flags, resolve Core
# boot-frame offset relative to Mesen's 7-frame power-on boot, and normalize
# custom LogKey button columns into fixed 8-char P1|P2 rows (UDLRSSBA).
python3 - "$BK2_PATH" "$NORM_INPUT" "$META_FILE" "${BOOT_FRAMES:-}" << 'PYEOF'
import os
import re
import sys
import zipfile

bk2_path, norm_out, meta_out, boot_override = sys.argv[1:5]

if zipfile.is_zipfile(bk2_path):
    with zipfile.ZipFile(bk2_path) as zf:
        names = {name.lstrip("./").lower(): name for name in zf.namelist()}
        if "input log.txt" not in names:
            sys.exit(f"Error: {bk2_path} is missing 'Input Log.txt'")
        input_text = zf.read(names["input log.txt"]).decode("utf-8", errors="replace")
        header_text = (
            zf.read(names["header.txt"]).decode("utf-8", errors="replace")
            if "header.txt" in names else ""
        )
else:
    with open(bk2_path, "rb") as fh:
        input_text = fh.read().decode("utf-8", errors="replace")
    header_text = ""

header = {}
for raw in header_text.splitlines():
    line = raw.strip()
    if not line:
        continue
    m = re.match(r"^(\S+)\s+(.*)$", line)
    if m:
        header[m.group(1).lower()] = m.group(2).strip()

if header.get("startsfromsavestate", "").lower() in ("true", "1"):
    sys.exit(f"Error: {bk2_path} starts from a savestate (not supported).")
if header.get("startsfromsaveram", "").lower() in ("true", "1"):
    sys.exit(f"Error: {bk2_path} starts from save RAM (not supported).")

core = header.get("core", "NesHawk")
if boot_override:
    boot_frames = int(boot_override)
elif core.lower() == "quicknes":
    boot_frames = 6
else:
    boot_frames = 7

# Mesen runs 7 power-on boot frames (1st ScreenRoutines NMI at ppu.frameCount=8).
# QuickNES BK2 has 6 boot frames (1st NMI at BK2 frame 7 -> offset -1);
# NesHawk BK2 has 7 boot frames (1st NMI at BK2 frame 8 -> offset 0).
frame_offset = boot_frames - 7

BUTTON_IDX = {
    "up": 0, "down": 1, "left": 2, "right": 3,
    "start": 4, "select": 5, "b": 6, "a": 7,
}

# Default BizHawk NES LogKey groups: #Power|Reset|#P1 UDLRSSBA|#P2 UDLRSSBA|
groups = [
    [("power", 0), ("reset", 0)],
    [("p1", i) for i in range(8)],
    [("p2", i) for i in range(8)],
]

def map_key(raw_key: str):
    key = raw_key.strip().lower()
    if key in ("power", "reset"):
        return (key, 0)
    m = re.match(r"^p([12])\s+(.+)$", key)
    if m:
        idx = BUTTON_IDX.get(m.group(2))
        return (f"p{m.group(1)}", idx) if idx is not None else ("ignore", 0)
    idx = BUTTON_IDX.get(key)
    return ("p1", idx) if idx is not None else ("ignore", 0)

in_input = False
saw_marker = False
count = 0

with open(norm_out, "w", encoding="utf-8") as out:
    for raw in input_text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line == "[Input]":
            in_input = True
            saw_marker = True
            continue
        if line == "[/Input]":
            if saw_marker:
                break
            continue
        if line.startswith("LogKey:"):
            spec = line.split(":", 1)[1].strip()
            raw_groups = [g for g in spec.split("#") if g]
            if raw_groups:
                groups = [
                    [map_key(name) for name in g.split("|") if name.strip()]
                    for g in raw_groups
                ]
            continue
        if saw_marker and not in_input:
            continue
        if not line.startswith("|"):
            continue

        inner = line[1:-1] if line.endswith("|") else line[1:]
        cols = inner.split("|")
        p1 = ["."] * 8
        p2 = ["."] * 8
        flags = [".", "."]  # R, P

        for g_idx in range(min(len(cols), len(groups))):
            col = cols[g_idx]
            actions = groups[g_idx]
            for i in range(min(len(col), len(actions))):
                ch = col[i]
                if ch in (".", " "):
                    continue
                kind, bit_idx = actions[i]
                if kind == "p1":
                    p1[bit_idx] = "1"
                elif kind == "p2":
                    p2[bit_idx] = "1"
                elif kind == "reset":
                    flags[0] = "R"
                elif kind == "power":
                    flags[1] = "P"

        out.write(f"{''.join(flags)}|{''.join(p1)}|{''.join(p2)}\n")
        count += 1

if count == 0:
    sys.exit(f"Error: {bk2_path} contains no input frames.")

with open(meta_out, "w", encoding="utf-8") as mf:
    mf.write(f"BK2_CORE={core!r}\n")
    mf.write(f"BOOT_FRAMES={boot_frames}\n")
    mf.write(f"FRAME_OFFSET={frame_offset}\n")
    mf.write(f"BK2_FRAMES={count}\n")
PYEOF

# shellcheck disable=SC1090
source "$META_FILE"

MAX_BK2_FRAMES="${MAX_FRAMES:-$BK2_FRAMES}"
TOTAL_MESEN_FRAMES=$((MAX_BK2_FRAMES - FRAME_OFFSET))

echo "BK2: $BK2_PATH (core=$BK2_CORE, bootFrames=$BOOT_FRAMES, frameOffset=$FRAME_OFFSET, bk2Frames=$MAX_BK2_FRAMES, mesenFrames=$TOTAL_MESEN_FRAMES)"
echo "Output directory: $OUT_DIR"

cat << EOF > "$LUA_SCRIPT"
local input_path = $(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$NORM_INPUT")
local tsv_path = $(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$TSV_OUT")
local frame_offset = $FRAME_OFFSET

local EMPTY_PAD = {
  up = false, down = false, left = false, right = false,
  start = false, select = false, b = false, a = false,
}
local frames = {}
local has_p2 = false
for line in io.lines(input_path) do
  local flags, p1, p2 = line:match("^([^|]+)|([^|]+)|([^|]+)$")
  if p1 then
    local entry = {
      p1 = {
        up     = p1:sub(1,1) ~= ".",
        down   = p1:sub(2,2) ~= ".",
        left   = p1:sub(3,3) ~= ".",
        right  = p1:sub(4,4) ~= ".",
        start  = p1:sub(5,5) ~= ".",
        select = p1:sub(6,6) ~= ".",
        b      = p1:sub(7,7) ~= ".",
        a      = p1:sub(8,8) ~= ".",
      },
    }
    if p2 ~= "........" then
      has_p2 = true
      entry.p2 = {
        up     = p2:sub(1,1) ~= ".",
        down   = p2:sub(2,2) ~= ".",
        left   = p2:sub(3,3) ~= ".",
        right  = p2:sub(4,4) ~= ".",
        start  = p2:sub(5,5) ~= ".",
        select = p2:sub(6,6) ~= ".",
        b      = p2:sub(7,7) ~= ".",
        a      = p2:sub(8,8) ~= ".",
      }
    end
    frames[#frames + 1] = entry
  end
end

local mem = emu.memType.nesMemory
local read = emu.read
local getState = emu.getState
local setInput = emu.setInput

local out = assert(io.open(tsv_path, "a"))

-- Write the TSV header once, when the file is fresh. The shell removes the
-- file before the first chunk; later chunks append to the same file, so a
-- header written unconditionally would repeat mid-file.
if out:seek("end") == 0 then
  out:write("frame\toperMode\toperModeTask\tworld\tlevel\tarea\tframeCounter\tintervalTimerControl\tplayerX\tplayerYHigh\tplayerY\tplayerState\tplayerXSpeed\tplayerYSpeed\tplayerStatus\tlives\tcoins\tscreenLeftX\tprng\toam\n")
  out:flush()
end

emu.addEventCallback(function()
  local bk2_i = getState()["ppu.frameCount"] + frame_offset
  local inp = frames[bk2_i]
  if inp then
    setInput(inp.p1, 0)
    if has_p2 then setInput(inp.p2 or EMPTY_PAD, 1) end
  end
end, emu.eventType.inputPolled)

-- One TSV row per frame, aligned to 1-based BK2 frame number:
--   frame = ppu.frameCount + frame_offset (0 for NesHawk, -1 for QuickNes).
local n = 0
emu.addEventCallback(function()
  local bk2_f = getState()["ppu.frameCount"] + frame_offset
  if bk2_f < 1 then return end
  local px = read(0x006D, mem) * 256 + read(0x0086, mem)
  local scr = read(0x071A, mem) * 256 + read(0x071C, mem)
  local rng = string.format("%02x%02x%02x%02x%02x%02x%02x",
    read(0x07A7, mem), read(0x07A8, mem), read(0x07A9, mem),
    read(0x07AA, mem), read(0x07AB, mem), read(0x07AC, mem), read(0x07AD, mem))
  local oam_parts = {}
  for addr = 0x0200, 0x02FF do
    oam_parts[#oam_parts + 1] = string.format("%02x", read(addr, mem))
  end
  local oam = table.concat(oam_parts)
  out:write(string.format("%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%s\t%s\n",
    bk2_f, read(0x0770, mem), read(0x0772, mem),
    read(0x075F, mem), read(0x075C, mem), read(0x0760, mem),
    read(0x0009, mem), read(0x077F, mem),
    px, read(0x00B5, mem), read(0x00CE, mem), read(0x001D, mem),
    read(0x0057, mem, true), read(0x009F, mem, true),
    read(0x0756, mem), read(0x075A, mem), read(0x075E, mem),
    scr, rng, oam))
  n = n + 1
  if n % 250 == 0 then out:flush() end
end, emu.eventType.endFrame)

emu.addEventCallback(function()
  out:close()
end, emu.eventType.scriptEnded)
EOF

rm -f "$TSV_OUT"
prev=""
bk2_done=0
while [ "$bk2_done" -lt "$MAX_BK2_FRAMES" ]; do
  bk2_end=$((bk2_done + CHUNK_SIZE))
  if [ "$bk2_end" -gt "$MAX_BK2_FRAMES" ]; then
    bk2_end="$MAX_BK2_FRAMES"
  fi
  if [ -z "$prev" ]; then
    chunk=$((bk2_end - FRAME_OFFSET))
  else
    chunk=$((bk2_end - bk2_done))
  fi
  outstate="$OUT_DIR/f_${bk2_end}.mss"
  if [ -z "$prev" ]; then
    "$MESEN_BIN" "$ROM_PATH" --lua "$LUA_SCRIPT" --lua-allow-io --frames "$chunk" --save-state "$outstate" --timeout "$MESEN_TIMEOUT" || exit 1
  else
    "$MESEN_BIN" "$ROM_PATH" --load-state "$prev" --lua "$LUA_SCRIPT" --lua-allow-io --frames "$chunk" --save-state "$outstate" --timeout "$MESEN_TIMEOUT" || exit 1
  fi
  echo "=== CHECKPOINT $bk2_end DONE ==="
  prev="$outstate"
  bk2_done="$bk2_end"
done
