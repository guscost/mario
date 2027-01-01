local frames = {}
local buttonNames = {"right", "left", "down", "up", "start", "select", "b", "a"}
local movie = os.getenv("MESEN_FM2") or "movies/Super Mario Bros. Minus World.fm2"
for line in io.lines(movie) do
  if line:sub(1, 1) == "|" then
    local buttons = assert(line:match("^|0|([^|]+)|||\r?$"), "Expected a single-player FM2 with no reset or power commands")
    assert(#buttons == 8, "Expected eight controller buttons")
    local input = {}
    for i, name in ipairs(buttonNames) do
      input[name] = buttons:sub(i, i) ~= "."
    end
    frames[#frames + 1] = input
  end
end
assert(#frames > 0, "FM2 contains no input frames")

emu.addEventCallback(function()
  local frame = emu.getState()["ppu.frameCount"] + 1
  if frames[frame] then emu.setInput(frames[frame], 0) end
end, emu.eventType.inputPolled)
