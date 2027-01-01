cat << 'EOF' > /tmp/profile_subs.lua
local fm2_path = "movies/smb1 playaround2.fm2"
local frames = {}
for line in io.lines(fm2_path) do
if line:sub(1,1) == "|" then
local p1 = line:match("^|%d+|([^|]+)|")
if p1 then
frames[#frames + 1] = {
right = p1:sub(1,1) ~= ".",
left = p1:sub(2,2) ~= ".",
down = p1:sub(3,3) ~= ".",
up = p1:sub(4,4) ~= ".",
start = p1:sub(5,5) ~= ".",
select = p1:sub(6,6) ~= ".",
b = p1:sub(7,7) ~= ".",
a = p1:sub(8,8) ~= ".",
}
end
end
end

local getState = emu.getState
local setInput = emu.setInput
local mem = emu.memType.nesMemory
local read = emu.read

emu.addEventCallback(function()
local fm2_i = getState()["ppu.frameCount"] + 1
local inp = frames[fm2_i]
if inp then setInput(inp, 0) end
end, emu.eventType.inputPolled)

local t = {}
local startFm2 = 0
local startScan, startDot = 0, 0

local function mark(name)
return function() t[name] = getState()["cpu.cycleCount"] end
end

emu.addMemoryCallback(function()
t = {}
local st = getState()
t.treeStart = st["cpu.cycleCount"]
startFm2 = st["ppu.frameCount"] + 1
startScan = st["ppu.scanline"]
startDot = st["ppu.cycle"]
end, emu.callbackType.exec, 0x8175)

emu.addMemoryCallback(mark("fbStart"), emu.callbackType.exec, 0xaefe)
emu.addMemoryCallback(mark("enStart"), emu.callbackType.exec, 0xaf01)
emu.addMemoryCallback(mark("plGfxStart"), emu.callbackType.exec, 0xaf10)
emu.addMemoryCallback(mark("blkStart"), emu.callbackType.exec, 0xaf19)
emu.addMemoryCallback(mark("miscStart"), emu.callbackType.exec, 0xaf29)
emu.addMemoryCallback(mark("canStart"), emu.callbackType.exec, 0xaf2c)
emu.addMemoryCallback(mark("tmrStart"), emu.callbackType.exec, 0xaf35)
emu.addMemoryCallback(mark("musStart"), emu.callbackType.exec, 0xaf3b)
emu.addMemoryCallback(mark("parChk"), emu.callbackType.exec, 0xaf6f)
emu.addMemoryCallback(mark("parRun"), emu.callbackType.exec, 0xaf8f)

emu.addMemoryCallback(function()
if read(0x0770, mem) == 1 and read(0x0772, mem) == 3 and t.treeStart then
local st = getState()
local total = st["cpu.cycleCount"] - t.treeStart
local endFm2 = st["ppu.frameCount"] + 1
local lag = (endFm2 > startFm2) and 1 or 0
if total > 21500 or lag == 1 then
local pRun = t.parRun and (st["cpu.cycleCount"] - t.parRun) or 0
print(string.format(
"fm2=%d tot=%d lag=%d | pCtrl=%d fb=%d en=%d pGfx=%d blk=%d misc=%d can=%d tmr=%d par=%d",
startFm2, total, lag,
(t.fbStart or t.treeStart) - t.treeStart,
(t.enStart or 0) - (t.fbStart or 0),
(t.plGfxStart or 0) - (t.enStart or 0),
(t.blkStart or 0) - (t.plGfxStart or 0),
(t.miscStart or 0) - (t.blkStart or 0),
(t.canStart or 0) - (t.miscStart or 0),
(t.tmrStart or 0) - (t.canStart or 0),
(t.parChk or 0) - (t.tmrStart or 0),
st["cpu.cycleCount"] - (t.parChk or st["cpu.cycleCount"])
))
end
end
end, emu.callbackType.exec, 0x8178)
EOF
for spec in "f_5000.mss 100" "f_20000.mss 3930" "f_35000.mss 635" "f_45000.mss 4740" "f_50000.mss 4815" "f_55000.mss 5250" "f_60000.mss 2120"; do
set -- $spec
echo "=== $1 ($2 frames) ==="
mesen-agent www/smb.nes --load-state "/tmp/tas_states/$1" --lua /tmp/profile_subs.lua --lua-allow-io --frames "$2" --timeout 120 | grep "^fm2=" | tail -n 25
done