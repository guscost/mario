local fm2_path = "Super Mario Bros. Warpless.fm2"
local frames = {}
for line in io.lines(fm2_path) do
  if line:sub(1,1) == "|" then
    local p1 = line:match("^|%d+|([^|]+)|")
    if p1 then
      frames[#frames + 1] = {
        right = p1:sub(1,1) ~= ".", left = p1:sub(2,2) ~= ".",
        down = p1:sub(3,3) ~= ".", up = p1:sub(4,4) ~= ".",
        start = p1:sub(5,5) ~= ".", select = p1:sub(6,6) ~= ".",
        b = p1:sub(7,7) ~= ".", a = p1:sub(8,8) ~= ".",
      }
    end
  end
end
local mem = emu.memType.nesMemory
local read = emu.read
local getState = emu.getState
local setInput = emu.setInput
local out = assert(io.open("/tmp/fireball_ram.tsv", "w"))
out:write("frame\tmode\ttask\tarea\tplayerX\tplayerY\tbuttons\tfbState\tfbXSpeed\tfbXPage\tfbX\tfbYSpeed\tfbYHigh\tfbY\tfbXFrac\tfbYFrac\tfbYForce\tfbBounce\tenemyState\tenemyXFrac\tenemyYFrac\tenemyYForce\tzp\n")
emu.addEventCallback(function()
  local i = getState()["ppu.frameCount"] + 1
  local inp = frames[i]
  if inp then setInput(inp, 0) end
end, emu.eventType.inputPolled)
local function bytes(start, count)
  local values = {}
  for i = 0, count - 1 do values[#values + 1] = string.format("%02x", read(start + i, mem)) end
  return table.concat(values)
end
emu.addEventCallback(function()
  local i = getState()["ppu.frameCount"] + 1
  if i < 12000 or i > 14720 then return end
  local input = frames[i] or {}
  local buttons = string.format("%d%d%d%d%d%d%d%d",
    input.right and 1 or 0, input.left and 1 or 0, input.down and 1 or 0, input.up and 1 or 0,
    input.start and 1 or 0, input.select and 1 or 0, input.b and 1 or 0, input.a and 1 or 0)
  local fields = {
    tostring(i), bytes(0x0770, 1), bytes(0x0772, 1), bytes(0x0760, 1),
    string.format("%04x", read(0x006d, mem) * 256 + read(0x0086, mem)), bytes(0x00b5, 1) .. bytes(0x00ce, 1), buttons,
    bytes(0x0024, 1) .. bytes(0x0025, 1), bytes(0x005e, 1) .. bytes(0x005f, 1), bytes(0x0074, 1) .. bytes(0x0075, 1), bytes(0x008d, 1) .. bytes(0x008e, 1),
    bytes(0x00a6, 1) .. bytes(0x00a7, 1), bytes(0x00bc, 1) .. bytes(0x00bd, 1), bytes(0x00d5, 1) .. bytes(0x00d6, 1), bytes(0x0407, 1) .. bytes(0x0408, 1),
    bytes(0x041d, 1) .. bytes(0x041e, 1), bytes(0x043a, 1) .. bytes(0x043b, 1), bytes(0x003a, 1) .. bytes(0x003b, 1),
    bytes(0x001e, 6), bytes(0x0401, 6), bytes(0x0417, 6), bytes(0x0434, 6), bytes(0x0000, 256),
  }
  out:write(table.concat(fields, "\t") .. "\n")
end, emu.eventType.endFrame)
emu.addEventCallback(function() out:close() end, emu.eventType.scriptEnded)
