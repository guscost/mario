local frames = {}
for line in io.lines("movies/Super Mario Bros. Minus World.fm2") do
  local buttons = line:match("^|0|([^|]+)|")
  if buttons then
    local input = {}
    for i, name in ipairs({"right", "left", "down", "up", "start", "select", "b", "a"}) do
      input[name] = buttons:sub(i, i) ~= "."
    end
    frames[#frames + 1] = input
  end
end

emu.addEventCallback(function()
  local frame = emu.getState()["ppu.frameCount"] + 1
  if frames[frame] then emu.setInput(frames[frame], 0) end
end, emu.eventType.inputPolled)
