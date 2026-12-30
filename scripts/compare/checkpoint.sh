mkdir -p /tmp/tas_states
cat << 'EOF' > /tmp/trace_chunk.lua
local fm2_path = "smb_all items, rta rule_NTA2008.fm2"
local frames = {}
for line in io.lines(fm2_path) do
  if line:sub(1,1) == "|" then
    local p1 = line:match("^|%d+|([^|]+)|")
    if p1 then
      frames[#frames + 1] = {
        right  = p1:sub(1,1) ~= ".",
        left   = p1:sub(2,2) ~= ".",
        down   = p1:sub(3,3) ~= ".",
        up     = p1:sub(4,4) ~= ".",
        start  = p1:sub(5,5) ~= ".",
        select = p1:sub(6,6) ~= ".",
        b      = p1:sub(7,7) ~= ".",
        a      = p1:sub(8,8) ~= ".",
      }
    end
  end
end

local mem = emu.memType.nesMemory
local read = emu.read
local getState = emu.getState
local setInput = emu.setInput

local out = assert(io.open("/tmp/tas_states/mesen_run.tsv", "a"))

emu.addEventCallback(function()
  local fm2_i = getState()["ppu.frameCount"] + 1
  local inp = frames[fm2_i]
  if inp then setInput(inp, 0) end
end, emu.eventType.inputPolled)

local n = 0
emu.addEventCallback(function()
  local fm2_f = getState()["ppu.frameCount"] + 1
  local px = read(0x006D, mem) * 256 + read(0x0086, mem)
  local scr = read(0x071A, mem) * 256 + read(0x071C, mem)
  local rng = string.format("%02x%02x%02x%02x%02x%02x%02x",
    read(0x07A7, mem), read(0x07A8, mem), read(0x07A9, mem),
    read(0x07AA, mem), read(0x07AB, mem), read(0x07AC, mem), read(0x07AD, mem))
  out:write(string.format("%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%s\n",
    fm2_f, read(0x0770, mem), read(0x0772, mem),
    read(0x075F, mem), read(0x075C, mem), read(0x0760, mem),
    read(0x0009, mem), read(0x077F, mem),
    px, read(0x00B5, mem), read(0x00CE, mem), read(0x001D, mem),
    read(0x0057, mem, true), read(0x009F, mem, true),
    read(0x0756, mem), read(0x075A, mem), read(0x075E, mem),
    scr, rng))
  n = n + 1
  if n % 250 == 0 then out:flush() end
end, emu.eventType.endFrame)

emu.addEventCallback(function()
  out:close()
end, emu.eventType.scriptEnded)
EOF
rm -f /tmp/tas_states/mesen_run.tsv
prev=""
for endf in 5000 10000 15000 20000 25000 30000 35000 40000 45000 50000 55000 60000 65000 70000 72300; do
  if [ "$endf" = "72300" ]; then chunk=2300; else chunk=5000; fi
  outstate="/tmp/tas_states/f_${endf}.mss"
  if [ -z "$prev" ]; then
    mesen-agent www/smb.nes --lua /tmp/trace_chunk.lua --lua-allow-io --frames "$chunk" --save-state "$outstate" --timeout 180 || exit 1
  else
    mesen-agent www/smb.nes --load-state "$prev" --lua /tmp/trace_chunk.lua --lua-allow-io --frames "$chunk" --save-state "$outstate" --timeout 180 || exit 1
  fi
  echo "=== CHECKPOINT $endf DONE ==="
  prev="$outstate"
done
