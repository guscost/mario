-- Mesen driver: feed FM2 inputs (generated as Lua table by gen-inputs.ts) and
-- dump selected RAM after each frame. Run with --lua-allow-io.
local inputs = dofile(emu.getScriptDataFolder() .. "/inputs.lua")
local out = io.open(emu.getScriptDataFolder() .. "/mesen.csv", "w")
local RAM = 46 -- emu.memType.nesInternalRam
local function r(a) return emu.read(a, RAM) end
local function r16(a) return emu.read16(a, RAM) end
local function s8(a) local v = r(a) if v >= 128 then return v - 256 end return v end
local function hex(v) return string.format("%02x", v) end
out:write("frame,operMode,operTask,frameCounter,interval,prng,world,area,level,lives,score,coins,time,playerX,playerY,playerXSpeed,playerYSpeed,playerXMF,playerYMF,scrollX,scroll32,enemy0X,enemy0Y,enemy0Speed,enemy0State,enemy0Id,enemy1X,enemy1Y,enemy1Speed,enemy1State,enemy1Id,enemy2X,enemy2Y,enemy2Speed,enemy2State,enemy2Id,enemy3X,enemy3Y,enemy3Speed,enemy3State,enemy3Id,enemy4X,enemy4Y,enemy4Speed,enemy4State,enemy4Id,enemy5X,enemy5Y,enemy5Speed,enemy5State,enemy5Id\n")
local frame = 0
local function dump()
  local px = r(0x86) + r(0x6d) * 256
  local py = r(0xce) + r(0xb5) * 256
  local scroll = r(0x73f) + r(0x73d) * 256
  local score = r(0x7dd) * 10000 + r(0x7de) * 1000 + r(0x7df) * 100 + r(0x7e0) * 10 + r(0x7e1)
  local coins = r(0x75e)
  local time = r(0x7f8) * 100 + r(0x7f9) * 10 + r(0x7fa)
  local prng = ""
  for i = 0, 6 do prng = prng .. hex(r(0x7a7 + i)) end
  local parts = {
    tostring(frame), tostring(r(0x770)), tostring(r(0x772)), tostring(r(0x09)),
    tostring(r(0x77f)), prng, tostring(r(0x75f)), tostring(r(0x760)), tostring(r(0x75c)),
    tostring(r(0x75a)), tostring(score), tostring(coins), tostring(time),
    tostring(px), tostring(py), tostring(s8(0x57)), tostring(s8(0x9f)),
    tostring(r(0x705)), tostring(r(0x433)),
    tostring(scroll), tostring(r(0x73d)),
  }
  for slot = 0, 5 do
    local base = 0x87 + slot
    local ybase = 0xcf + slot
    local x = r(base) + r(0x6e + slot) * 256
    local y = r(ybase) + r(0xb6 + slot) * 256
    parts[#parts + 1] = tostring(x)
    parts[#parts + 1] = tostring(y)
    parts[#parts + 1] = tostring(s8(0x58 + slot))
    parts[#parts + 1] = tostring(r(0x1e + slot))
    parts[#parts + 1] = tostring(r(0x16 + slot))
  end
  out:write(table.concat(parts, ",") .. "\n")
end
-- emu.setInput at startFrame takes effect on the next frame, and each
-- InitializeArea drops one NMI (lag frame) that consumes an input without
-- advancing the game. Feed inputs[frame - lag] so the NMI that reads it
-- sees the FM2 line for that frame; lag grows by one per area transition.
local lag = 1
local prevArea, prevLevel
emu.addEventCallback(function()
  frame = frame + 1
  local inp = inputs[frame - lag]
  if inp then
    emu.setInput({
      right = inp:find("R") ~= nil, left = inp:find("L") ~= nil,
      down = inp:find("D") ~= nil, up = inp:find("U") ~= nil,
      start = inp:find("T") ~= nil, select = inp:find("S") ~= nil,
      b = inp:find("B") ~= nil, a = inp:find("A") ~= nil,
    })
  end
end, emu.eventType.startFrame)
emu.addEventCallback(function()
  dump()
  local area, level = r(0x760), r(0x75c)
  if r(0x772) == 1 and r(0x09) == 0 and prevArea ~= nil and (area ~= prevArea or level ~= prevLevel) then
    lag = lag + 1
  end
  prevArea, prevLevel = area, level
end, emu.eventType.endFrame)
