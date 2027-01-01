local mem = emu.memType.nesMemory
local function read(addr) return emu.read(addr, mem) end
local function write(addr, value) emu.write(addr, value, mem) end
local bowserStaged, mushroomStaged, flowerStaged, complete = false, false, false, false

local function stagePickup(kind)
  local slot = 5
  write(0x0f + slot, 1)
  write(0x16 + slot, 0x2e)
  write(0x1e + slot, 0x80)
  write(0x58 + slot, 0)
  write(0x87 + slot, read(0x86))
  write(0x6e + slot, read(0x6d))
  write(0xcf + slot, read(0xce) + (kind == 0 and 8 or 16))
  write(0xb6 + slot, 1)
  write(0x491 + slot, 0)
  write(0x49a + slot, 3)
  write(0x39, kind)
end

emu.addEventCallback(function()
  local frame = emu.getState()["ppu.frameCount"] + 1
  local mode, task = read(0x0770), read(0x0772)
  if not bowserStaged and mode == 2 and task == 0 and read(0x075f) == 0 then
    local slot = read(0x0368)
    write(0x16 + slot, 0x2d)
    write(0x1e + slot, 0)
    write(0x87 + slot, read(0x86))
    write(0x6e + slot, read(0x6d))
    write(0xcf + slot, read(0xce) + 8)
    write(0xb6 + slot, 1)
    write(0x491 + slot, 0)
    bowserStaged = true
    emu.log("Staged live Bowser after the axe at frame " .. frame)
  end
  if read(0x075f) ~= 1 or mode ~= 1 or task ~= 3 or read(0x0e) ~= 8 then return end
  local size, status = read(0x0754), read(0x0756)
  if not mushroomStaged and status == 0 and size == 0 then
    emu.log("World 2-1 retained large size and small status at frame " .. frame)
    stagePickup(0)
    mushroomStaged = true
  elseif mushroomStaged and not flowerStaged and status == 1 and size == 1 then
    emu.log("Mushroom produced small size and Super status at frame " .. frame)
    stagePickup(1)
    flowerStaged = true
  elseif flowerStaged and not complete and status == 2 and size == 1 then
    emu.log("Flower produced Small Fire Mario at frame " .. frame)
    complete = true
  end
end, emu.eventType.endFrame)
