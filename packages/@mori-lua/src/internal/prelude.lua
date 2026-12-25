-- The runtime a Lua notebook's cells run in, loaded once into each Lua state.
--
-- The worker hands in three host functions and the chart theme: `stopped` answers
-- whether the running execution was interrupted or cancelled, `write` appends console
-- text, `png` encodes RGB pixels as a base64 PNG, and `theme` holds the light colors
-- and stylesheet of `@mori/design/Chart`. `NAN` is the text that stands for NaN in exported rows. `tableOf` and
-- `columnOf` take the rows a cell shows, where the key `EXACT` marks a number JSON cannot hold. The prelude answers the entry points the worker
-- calls, which take and return strings so values never cross the boundary as
-- wasmoon proxies.
--
-- The namespace holds each bound name's value. An execution runs its chunk in a fresh
-- environment that holds the values of the names it reads and falls back to the
-- globals, so a cell's global assignments stay in that environment until the
-- execution binds them.
local stopped, write, png, tableOf, columnOf, theme, NAN, EXACT = ...

local NS = {}
local INTERRUPTED = setmetatable({}, { __tostring = function() return "Interrupted" end })
local HOOK_COUNT = 4000

local raw = {
  pcall = pcall,
  xpcall = xpcall,
  error = error,
  pack = table.pack,
  create = coroutine.create,
  resume = coroutine.resume,
  close = coroutine.close,
  sethook = debug.sethook,
  traceback = debug.traceback,
}

local function hook()
  if stopped() then
    raw.error(INTERRUPTED, 0)
  end
end

-- A caught interrupt keeps unwinding, so `pcall` around a loop cannot swallow it.
local function rethrow(ok, ...)
  if not ok and (...) == INTERRUPTED then
    raw.error(INTERRUPTED, 0)
  end
  return ok, ...
end

function pcall(f, ...)
  return rethrow(raw.pcall(f, ...))
end

function xpcall(f, handler, ...)
  return rethrow(raw.xpcall(f, function(message)
    if message == INTERRUPTED then
      return message
    end
    return handler(message)
  end, ...))
end

-- Lua-level hooks belong to one thread, so each coroutine gets the interrupt hook.
function coroutine.create(f)
  local co = raw.create(f)
  raw.sethook(co, hook, "", HOOK_COUNT)
  return co
end

function coroutine.resume(co, ...)
  return rethrow(raw.resume(co, ...))
end

function coroutine.close(co)
  return rethrow(raw.close(co))
end

function coroutine.wrap(f)
  local co = coroutine.create(f)
  return function(...)
    local function finish(ok, ...)
      if not ok then
        raw.error((...), 0)
      end
      return ...
    end
    return finish(raw.resume(co, ...))
  end
end

function debug.sethook()
  raw.error("debug.sethook is reserved for interrupting cells", 2)
end

function os.exit()
  raw.error("A cell cannot exit the runtime", 2)
end

function io.read()
  raw.error("Cells cannot ask for input", 2)
end

-- The standard streams write to the console of the execution that writes them.
local function stream(name)
  local file = {}
  function file:write(...)
    local parts = table.pack(...)
    for i = 1, parts.n do
      parts[i] = tostring(parts[i])
    end
    write(name, table.concat(parts, "", 1, parts.n))
    return self
  end
  function file:flush()
    return self
  end
  function file:setvbuf()
    return true
  end
  return setmetatable(file, { __name = "FILE*", __tostring = function() return "file (" .. name .. ")" end })
end
io.stdout, io.stderr = stream("stdout"), stream("stderr")

function io.write(...)
  return io.stdout:write(...)
end

function print(...)
  local parts = table.pack(...)
  for i = 1, parts.n do
    parts[i] = tostring(parts[i])
  end
  write("stdout", table.concat(parts, "\t", 1, parts.n) .. "\n")
end

function warn(...)
  local first = ...
  if first ~= nil and select("#", ...) == 1 and tostring(first):sub(1, 1) == "@" then
    return
  end
  write("stderr", "Lua warning: " .. table.concat(table.pack(...), "", 1, select("#", ...)) .. "\n")
end

-- Values ------------------------------------------------------------------------

local Media = { __name = "media" }
Media.__index = Media
local Canvas = { __name = "canvas" }
Canvas.__index = Canvas
local Scale = { __name = "scale" }
Scale.__index = Scale

-- Whether a metatable marks records, as `mori.records` and imported tables carry.
local function marksRecords(meta)
  return type(meta) == "table" and rawget(meta, "__name") == "records"
end

-- The text of a number that is not finite, as every engine spells it.
local function spelled(value)
  if value ~= value then
    return "NaN"
  end
  return value == math.huge and "Infinity" or value == -math.huge and "-Infinity" or tostring(value)
end

local function number(value)
  if type(value) ~= "number" then
    return nil
  end
  if math.type(value) == "integer" then
    return string.format("%d", value)
  end
  if value ~= value or value == math.huge or value == -math.huge then
    return nil
  end
  for digits = 14, 17 do
    local text = string.format("%." .. digits .. "g", value)
    if tonumber(text) == value then
      if not text:find("[.eEn]") then
        text = text .. ".0"
      end
      return text
    end
  end
end

local escapes = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }

-- Text with each byte that is no UTF-8 replaced by U+FFFD, as browsers decode it. The
-- host would otherwise read past the end of a text that stops within a character.
local function decoded(text)
  local parts, at = {}, 1
  while at <= #text do
    local length, bad = utf8.len(text, at)
    if length ~= nil then
      break
    end
    parts[#parts + 1] = text:sub(at, bad - 1) .. "\u{FFFD}"
    at = bad + 1
  end
  return at == 1 and text or table.concat(parts) .. text:sub(at)
end

local function jsonString(text)
  return '"' .. decoded(text):gsub('[%c"\\]', function(char)
    return escapes[char] or string.format("\\u%04x", char:byte())
  end) .. '"'
end

-- The keys of a table in display order: a records value's columns, then sorted keys.
local function keysOf(value)
  local keys, strings, integers = {}, 0, 0
  for key in next, value do
    keys[#keys + 1] = key
    if type(key) == "string" then
      strings = strings + 1
    elseif math.type(key) == "integer" and key >= 1 then
      integers = integers + 1
    else
      return nil, "has a " .. type(key) .. " key"
    end
  end
  if strings > 0 and integers > 0 then
    return nil, "mixes list items and named fields"
  end
  if strings == 0 then
    if integers > 0 and (integers ~= rawlen(value) or rawget(value, integers) == nil) then
      return nil, "is a list with holes"
    end
    return nil
  end
  table.sort(keys)
  return keys
end

local function columnsOf(rows)
  local meta = getmetatable(rows)
  local present, columns = {}, {}
  if marksRecords(meta) and type(meta.columns) == "table" then
    for _, column in ipairs(meta.columns) do
      present[column] = true
      columns[#columns + 1] = column
    end
  end
  local listed = #columns
  for _, row in ipairs(rows) do
    for key in next, row do
      if not present[key] then
        present[key] = true
        columns[#columns + 1] = key
      end
    end
  end
  local unlisted = { table.unpack(columns, listed + 1) }
  table.sort(unlisted)
  table.move(unlisted, 1, #unlisted, listed + 1, columns)
  return columns
end

-- Whether a value is a non-empty list of plain tables whose keys are all names.
local function isRecords(value)
  local meta = getmetatable(value)
  if type(value) ~= "table" or meta ~= nil and not marksRecords(meta) then
    return false
  end
  local count = rawlen(value)
  if count == 0 or count > 1000000 then
    return false
  end
  local items = 0
  for key, row in next, value do
    if math.type(key) ~= "integer" or key < 1 or key > count then
      return false
    end
    if type(row) ~= "table" or getmetatable(row) ~= nil or next(row) == nil then
      return false
    end
    for field in next, row do
      if type(field) ~= "string" then
        return false
      end
    end
    items = items + 1
  end
  return items == count
end

-- Encodes a value as JSON. Strict encoding refuses what JSON cannot carry exactly,
-- naming the path, and loose encoding writes such values as text for display. With a
-- text for NaN in the limits, strict encoding writes numbers that are not finite too.
local function encode(value, strict, limits)
  local parts, seen = {}, {}
  local items = limits and limits.items or math.huge
  local depthLimit = limits and limits.depth or 64
  -- Raw encoding reads every table's own contents, whatever its metatable, to tell
  -- whether a value changed.
  local plain = limits and limits.raw
  local nan = limits and limits.nan

  local function refuse(path, message)
    raw.error({ refusal = path .. " " .. message }, 0)
  end

  local function put(value, path, depth, order)
    local kind = type(value)
    if value == nil then
      parts[#parts + 1] = "null"
    elseif kind == "boolean" then
      parts[#parts + 1] = value and "true" or "false"
    elseif kind == "number" then
      local text = number(value)
      if strict and nan == nil and math.type(value) == "integer" and (value > 9007199254740991 or value < -9007199254740991) then
        refuse(path, "is an integer beyond ±(2⁵³ − 1), so convert it to a string")
      end
      if text == nil then
        if strict and nan == nil then
          refuse(path, "is " .. tostring(value) .. ", which JSON cannot hold")
        end
        if nan == nil then
          text = jsonString(spelled(value))
        else
          -- JavaScript reads a number past the largest double as an infinity.
          text = value ~= value and jsonString(nan) or value > 0 and "1e999" or "-1e999"
        end
      end
      parts[#parts + 1] = text
    elseif kind == "string" then
      if strict and utf8.len(value) == nil then
        refuse(path, "is not UTF-8 text")
      end
      parts[#parts + 1] = jsonString(value)
    elseif kind == "table" then
      local meta = getmetatable(value)
      if meta ~= nil and not marksRecords(meta) and not plain then
        local name = type(meta) == "table" and rawget(meta, "__name")
        name = type(name) == "string" and name or "table with a metatable"
        if strict then
          refuse(path, "is a " .. name .. ", which JSON cannot hold")
        end
        parts[#parts + 1] = jsonString(name)
        return
      end
      if seen[value] then
        if strict then
          refuse(path, "refers to itself")
        end
        parts[#parts + 1] = '"[circular]"'
        return
      end
      if depth >= depthLimit then
        if strict then
          refuse(path, "nests deeper than " .. depthLimit .. " levels")
        end
        parts[#parts + 1] = '"[table]"'
        return
      end
      local keys, problem = keysOf(value)
      if problem ~= nil then
        if strict then
          refuse(path, problem)
        end
        keys = {}
        for key in next, value do
          keys[#keys + 1] = key
        end
        table.sort(keys, function(a, b)
          if type(a) == type(b) and (type(a) == "number" or type(a) == "string") then
            return a < b
          end
          return type(a) == "number"
        end)
      end
      seen[value] = true
      if keys == nil then
        local columns = isRecords(value) and columnsOf(value) or nil
        parts[#parts + 1] = "["
        for index = 1, math.min(rawlen(value), items) do
          if index > 1 then
            parts[#parts + 1] = ","
          end
          put(rawget(value, index), path .. "[" .. (index - 1) .. "]", depth + 1, columns)
        end
        parts[#parts + 1] = "]"
      else
        if order ~= nil then
          keys = {}
          for _, column in ipairs(order) do
            if value[column] ~= nil then
              keys[#keys + 1] = column
            end
          end
        end
        parts[#parts + 1] = "{"
        for index, key in ipairs(keys) do
          if index > items then
            break
          end
          if index > 1 then
            parts[#parts + 1] = ","
          end
          key = type(key) == "string" and key or tostring(key)
          parts[#parts + 1] = jsonString(key)
          parts[#parts + 1] = ":"
          local field = key:match("^[%a_][%w_]*$") and path .. "." .. key or path .. "[" .. jsonString(key) .. "]"
          local field_value = rawget(value, key)
          if field_value == nil then
            field_value = rawget(value, math.tointeger(tonumber(key)) or key)
          end
          put(field_value, field, depth + 1)
        end
        parts[#parts + 1] = "}"
      end
      seen[value] = nil
    else
      if strict then
        refuse(path, "is a " .. kind .. ", which JSON cannot hold")
      end
      parts[#parts + 1] = jsonString(kind)
    end
  end

  put(value, "$", 0)
  return table.concat(parts)
end

-- Hands the host a table of rows, one JSON array for each column, so no row and no field
-- name is written more than once. The host answers how many rows it takes, which are the
-- first ones of a table too large to keep. A number JSON cannot spell exactly, or that is
-- not finite, travels as an object whose one key is the host's secret, and the column is
-- marked for it.
local function sendRows(rows)
  local columns = columnsOf(rows)
  local count = tableOf(rawlen(rows), #columns)
  local limits = { depth = 8, items = 200 }
  for _, column in ipairs(columns) do
    -- Texts repeat in a column, and `table.concat` writes an integer as it is.
    local parts, texts, marked = {}, {}, false
    for index = 1, count do
      local field = rows[index][column]
      local kind = type(field)
      local text
      if field == nil then
        text = "null"
      elseif kind == "number" then
        if math.type(field) == "integer" then
          text = field
          if field > 9007199254740991 or field < -9007199254740991 then
            marked, text = true, '{"' .. EXACT .. '":"' .. field .. '"}'
          end
        elseif field ~= field or field == math.huge or field == -math.huge then
          marked, text = true, '{"' .. EXACT .. '":"' .. spelled(field) .. '"}'
        else
          text = string.format("%.17g", field)
        end
      elseif kind == "string" then
        text = texts[field]
        if text == nil then
          text = jsonString(field)
          texts[field] = text
        end
      elseif kind == "boolean" then
        text = field and "true" or "false"
      else
        text = encode(field, false, limits)
      end
      parts[index] = text
    end
    columnOf(column, marked, "[" .. table.concat(parts, ",") .. "]")
  end
end

local function typeName(value)
  local meta = getmetatable(value)
  local name = type(meta) == "table" and rawget(meta, "__name")
  if type(name) == "string" then
    if meta == Media then
      return value.mimetype == "text/markdown" and "markdown" or "html"
    end
    return marksRecords(meta) and "table" or name
  end
  local kind = type(value)
  if kind == "number" then
    return math.type(value)
  end
  return kind
end

local function short(text, limit)
  if #text <= limit then
    return text
  end
  local cut = limit - 1
  while cut > 0 and (text:byte(cut + 1) or 0) & 0xC0 == 0x80 do
    cut = cut - 1
  end
  return text:sub(1, cut) .. "…"
end

local function previewOf(value, depth)
  local kind = type(value)
  if kind == "string" then
    return (string.format("%q", value):gsub("\\\n", "\\n"))
  elseif kind == "number" then
    return number(value) or tostring(value)
  elseif kind ~= "table" then
    return (tostring(value):gsub(":? 0x%x+", ""))
  end
  local meta = getmetatable(value)
  if meta == Canvas then
    local frames = #value.frames
    return string.format("canvas %s × %s%s", number(value.width), number(value.height),
      frames > 0 and string.format(", %d frames", frames) or "")
  elseif meta == Media then
    return typeName(value) .. "(" .. #value.data .. " characters)"
  elseif meta == Scale then
    return string.format("scale %s–%s → %s–%s", number(value.d0), number(value.d1),
      number(value.r0), number(value.r1))
  end
  if depth >= 2 then
    return "{…}"
  end
  local keys, problem = keysOf(value)
  local parts = {}
  if problem ~= nil then
    return "{…}"
  elseif keys == nil then
    for index = 1, math.min(rawlen(value), 6) do
      parts[#parts + 1] = previewOf(rawget(value, index), depth + 1)
    end
    if rawlen(value) > 6 then
      parts[#parts + 1] = "…"
    end
  else
    for index, key in ipairs(keys) do
      if index > 6 then
        parts[#parts + 1] = "…"
        break
      end
      parts[#parts + 1] = tostring(key) .. " = " .. previewOf(rawget(value, key), depth + 1)
    end
  end
  local text = "{" .. table.concat(parts, ", ") .. "}"
  if keys == nil and rawlen(value) > 6 then
    text = text .. " (" .. rawlen(value) .. " items)"
  end
  return text
end

local function preview(value)
  return short(previewOf(value, 0), 100)
end

local function variable(name, value)
  return string.format('{"name":%s,"type":%s,"preview":%s}', jsonString(name),
    jsonString(typeName(value)), jsonString(preview(value)))
end

-- Drawing -----------------------------------------------------------------------

-- The theme's colors. A drawing carries the theme's stylesheet, which gives each of
-- them its dark value when the reader's theme is dark, so marks drawn in them follow
-- the theme and any other color stays as written.
draw = {
  ink = theme.ink,
  text = theme.text,
  muted = theme.muted,
  axis = theme.axis,
  grid = theme.grid,
  wash = theme.wash,
  paper = theme.paper,
  series = theme.series,
}
local stylesheet = theme.stylesheet

local function coordinate(value)
  if math.type(value) == "integer" then
    return tostring(value)
  end
  if type(value) ~= "number" or value ~= value or value == math.huge or value == -math.huge then
    raw.error("draw takes finite numbers for positions and sizes, not " .. tostring(value), 3)
  end
  local text = string.format("%.2f", value)
  text = text:gsub("0+$", "")
  text = text:gsub("%.$", "")
  return text == "-0" and "0" or text
end

-- Escapes text for SVG markup and drops the control characters XML forbids.
local function xml(text)
  return (tostring(text)
    :gsub("[%z\1-\8\11\12\14-\31]", "")
    :gsub('[&<>"]', { ["&"] = "&amp;", ["<"] = "&lt;", [">"] = "&gt;", ['"'] = "&quot;" }))
end

local fonts = {
  sans = "Inter,system-ui,-apple-system,sans-serif",
  mono = "'JetBrains Mono',ui-monospace,Menlo,monospace",
}

local styleKeys = {
  { "fill", "fill" },
  { "stroke", "stroke" },
  { "width", "stroke-width" },
  { "opacity", "opacity" },
  { "dash", "stroke-dasharray" },
  { "size", "font-size" },
  { "anchor", "text-anchor" },
  { "weight", "font-weight" },
  { "radius", "rx" },
}

local function attributes(style, defaults)
  local parts = {}
  for _, pair in ipairs(styleKeys) do
    local key, attribute = pair[1], pair[2]
    local value = style and style[key]
    if value == nil and defaults then
      value = defaults[key]
    end
    if value ~= nil then
      parts[#parts + 1] = " " .. attribute .. '="' .. (type(value) == "number" and coordinate(value) or xml(value)) .. '"'
    end
  end
  if style and style.font then
    parts[#parts + 1] = ' font-family="' .. xml(fonts[style.font] or style.font) .. '"'
  end
  if style and style.round then
    parts[#parts + 1] = ' stroke-linecap="round" stroke-linejoin="round"'
  end
  return table.concat(parts)
end

--- A canvas `width` by `height` units that renders as SVG.
-- `options.title` and `options.description` label the image, `options.background`
-- fills it, and `options.fps` sets the speed of the frames `canvas:frame()` starts.
function draw.canvas(width, height, options)
  options = options or {}
  coordinate(width)
  coordinate(height)
  local canvas = setmetatable({
    width = width,
    height = height,
    title = options.title,
    description = options.description,
    background = options.background == nil and draw.paper or options.background,
    fps = options.fps or 30,
    layer = {},
    frames = {},
  }, Canvas)
  canvas.base = canvas.layer
  return canvas
end

local function add(canvas, element)
  local layer = canvas.layer
  layer[#layer + 1] = element
  return canvas
end

function Canvas:circle(x, y, r, style)
  return add(self, '<circle cx="' .. coordinate(x) .. '" cy="' .. coordinate(y) .. '" r="' .. coordinate(r) .. '"'
    .. attributes(style, { fill = draw.ink }) .. "/>")
end

function Canvas:rect(x, y, w, h, style)
  return add(self, '<rect x="' .. coordinate(x) .. '" y="' .. coordinate(y) .. '" width="' .. coordinate(math.max(w, 0))
    .. '" height="' .. coordinate(math.max(h, 0)) .. '"' .. attributes(style, { fill = draw.ink }) .. "/>")
end

function Canvas:line(x1, y1, x2, y2, style)
  return add(self, '<line x1="' .. coordinate(x1) .. '" y1="' .. coordinate(y1) .. '" x2="' .. coordinate(x2)
    .. '" y2="' .. coordinate(y2) .. '"' .. attributes(style, { stroke = draw.ink }) .. "/>")
end

--- Draws a line through `points`, a list of `{x, y}` pairs or a flat list of numbers.
-- `style.close` closes it into a polygon, which `style.fill` fills.
function Canvas:path(points, style)
  local coordinates = {}
  if type(points[1]) == "table" then
    for index, point in ipairs(points) do
      coordinates[index] = coordinate(point[1] or point.x) .. "," .. coordinate(point[2] or point.y)
    end
  else
    for index = 1, #points - 1, 2 do
      coordinates[#coordinates + 1] = coordinate(points[index]) .. "," .. coordinate(points[index + 1])
    end
  end
  local tag = style and style.close and "polygon" or "polyline"
  return add(self, "<" .. tag .. ' points="' .. table.concat(coordinates, " ") .. '"'
    .. attributes(style, { stroke = draw.ink, fill = "none" }) .. "/>")
end

-- Text defaults travel as attributes, which a style's own attributes replace. A
-- stylesheet rule would win over every attribute, whatever the style sets.
local textDefaults = { fill = draw.text }

function Canvas:text(x, y, text, style)
  return add(self, '<text x="' .. coordinate(x) .. '" y="' .. coordinate(y) .. '"' .. attributes(style, textDefaults) .. ">"
    .. xml(text) .. "</text>")
end

local hexDigits = {}
for byte = 0, 255 do
  hexDigits[byte] = string.format("%02x", byte)
end

local function channel(value)
  value = math.floor(value + 0.5)
  return hexDigits[value < 0 and 0 or value > 255 and 255 or value]
end

--- The color `#rrggbb` for red, green, and blue from 0 to 255.
function draw.rgb(r, g, b)
  return "#" .. channel(r) .. channel(g) .. channel(b)
end

--- The color for a hue in degrees and saturation and lightness from 0 to 1.
function draw.hsl(h, s, l)
  h = (h % 360) / 60
  local c = (1 - math.abs(2 * l - 1)) * s
  local x = c * (1 - math.abs(h % 2 - 1))
  local m = l - c / 2
  local r, g, b
  if h < 1 then
    r, g, b = c, x, 0
  elseif h < 2 then
    r, g, b = x, c, 0
  elseif h < 3 then
    r, g, b = 0, c, x
  elseif h < 4 then
    r, g, b = 0, x, c
  elseif h < 5 then
    r, g, b = x, 0, c
  else
    r, g, b = c, 0, x
  end
  return draw.rgb((r + m) * 255, (g + m) * 255, (b + m) * 255)
end

local stops = {
  { 0.00, 17, 26, 74 },
  { 0.30, 24, 82, 120 },
  { 0.55, 22, 126, 108 },
  { 0.80, 132, 190, 140 },
  { 1.00, 246, 236, 196 },
}
local ramp = {}
for index = 0, 255 do
  local t = index / 255
  local upper = 2
  while stops[upper][1] < t do
    upper = upper + 1
  end
  local a, b = stops[upper - 1], stops[upper]
  local f = (t - a[1]) / (b[1] - a[1])
  ramp[index] = draw.rgb(a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f, a[4] + (b[4] - a[4]) * f)
end

--- A color from a navy, teal, and cream ramp for `t` from 0 to 1.
function draw.ramp(t)
  if t ~= t then
    t = 0
  end
  local index = math.floor(t * 255 + 0.5)
  return ramp[index < 0 and 0 or index > 255 and 255 or index]
end

--- Draws a raster of `cols` by `rows` pixels into the box at `x`, `y`.
-- `color(col, row)` answers each pixel, counting from 1, as a number from 0 to 1 on
-- `draw.ramp`, a `#rrggbb` string, red, green, and blue from 0 to 255, or nil for a
-- transparent pixel that shows the canvas behind it. A raster keeps its colors in
-- both themes, so the theme's series colors, which reach 3:1 on either surface, and
-- transparent pixels read in both. `style.smooth` blends pixels instead of drawing
-- them as squares.
function Canvas:pixels(x, y, w, h, cols, rows, color, style)
  if math.type(cols) ~= "integer" or math.type(rows) ~= "integer" or cols < 1 or rows < 1 then
    raw.error("pixels takes whole numbers of columns and rows", 2)
  end
  if cols * rows > 4000000 then
    raw.error("pixels draws at most four million pixels", 2)
  end
  local hex, at, cache = {}, 0, {}
  for row = 1, rows do
    for col = 1, cols do
      local r, g, b = color(col, row)
      local text
      if r == nil or r == false then
        text = "00000000"
      elseif g ~= nil then
        text = channel(r) .. channel(g) .. channel(b) .. "ff"
      elseif type(r) == "number" then
        text = draw.ramp(r):sub(2) .. "ff"
      else
        text = cache[r]
        if text == nil then
          local digits = type(r) == "string" and r:match("^#(%x%x%x%x%x%x)$")
          local short3 = type(r) == "string" and r:match("^#(%x%x%x)$")
          if short3 then
            digits = short3:gsub(".", "%0%0")
          end
          if not digits then
            raw.error("A pixel color is #rrggbb, a number from 0 to 1, red, green, and blue, or nil, not " .. tostring(r), 2)
          end
          text = digits:lower() .. "ff"
          cache[r] = text
        end
      end
      at = at + 1
      hex[at] = text
    end
  end
  local data = png(cols, rows, table.concat(hex))
  return add(self, '<image x="' .. coordinate(x) .. '" y="' .. coordinate(y) .. '" width="' .. coordinate(w)
    .. '" height="' .. coordinate(h) .. '" preserveAspectRatio="none"'
    .. (style and style.smooth and "" or ' style="image-rendering:pixelated"')
    .. ' href="data:image/png;base64,' .. data .. '"/>')
end

--- Starts the next animation frame. What the canvas drew before its first frame stays
-- behind every frame, and the frames play in order at the canvas's `fps`, looping.
function Canvas:frame()
  local frame = {}
  self.frames[#self.frames + 1] = frame
  self.layer = frame
  return self
end

local function ticks(lo, hi, count)
  if lo == hi then
    return { lo }
  end
  if lo > hi then
    lo, hi = hi, lo
  end
  local span = hi - lo
  local step = 10 ^ math.floor(math.log(span / count, 10))
  local error = span / count / step
  if error >= 7.5 then
    step = step * 10
  elseif error >= 3.5 then
    step = step * 5
  elseif error >= 1.5 then
    step = step * 2
  end
  local values = {}
  local first = math.ceil(lo / step - 1e-9)
  for index = first, math.floor(hi / step + 1e-9) do
    local value = tonumber(string.format("%.12g", index * step))
    values[#values + 1] = math.tointeger(value) or value
  end
  return values
end

--- A linear map from the domain `d0`–`d1` to the range `r0`–`r1`, called as `s(v)`.
function draw.scale(d0, d1, r0, r1)
  return setmetatable({ d0 = d0, d1 = d1, r0 = r0, r1 = r1 }, Scale)
end

function Scale:__call(value)
  if self.d1 == self.d0 then
    return (self.r0 + self.r1) / 2
  end
  return self.r0 + (value - self.d0) / (self.d1 - self.d0) * (self.r1 - self.r0)
end

--- About `count` round values across the scale's domain, for axis ticks.
function Scale:ticks(count)
  return ticks(self.d0, self.d1, count or 5)
end

--- The smallest and largest of `values`, or of each row's `key` field.
function draw.extent(values, key)
  local lo, hi
  for _, item in ipairs(values) do
    local value = key == nil and item or item[key]
    if type(value) == "number" then
      lo = (lo == nil or value < lo) and value or lo
      hi = (hi == nil or value > hi) and value or hi
    end
  end
  return lo, hi
end

--- A short label for a number, as axes write their ticks.
function draw.label(value)
  if math.type(value) == "integer" or value == math.floor(value) and math.abs(value) < 1e15 then
    local text = string.format("%d", value)
    return text:reverse():gsub("(%d%d%d)", "%1,"):reverse():gsub("^(-?),", "%1")
  end
  return (string.format("%.3g", value):gsub("e%+?(-?)0*(%d)", "e%1%2"))
end

--- Draws the axes of a plot whose positions come from the scales `x` and `y`.
-- `labels.x` and `labels.y` name the axes, and `labels.grid` draws a line at each
-- tick of `y` across the plot.
function Canvas:axes(x, y, labels)
  labels = labels or {}
  local left, right = math.min(x.r0, x.r1), math.max(x.r0, x.r1)
  local bottom, top = math.max(y.r0, y.r1), math.min(y.r0, y.r1)
  for _, value in ipairs(y:ticks(labels.yticks or 5)) do
    local at = y(value)
    if labels.grid then
      self:line(left, at, right, at, { stroke = draw.grid })
    end
    self:line(left - 4, at, left, at, { stroke = draw.axis })
    self:text(left - 7, at + 4, draw.label(value), { size = 11, fill = draw.muted, anchor = "end" })
  end
  for _, value in ipairs(x:ticks(labels.xticks or 6)) do
    local at = x(value)
    self:line(at, bottom, at, bottom + 4, { stroke = draw.axis })
    self:text(at, bottom + 16, draw.label(value), { size = 11, fill = draw.muted, anchor = "middle" })
  end
  self:line(left, bottom, right, bottom, { stroke = draw.axis })
  self:line(left, top, left, bottom, { stroke = draw.axis })
  if labels.x then
    self:text(right, bottom + 32, labels.x, { size = 12, fill = draw.text, anchor = "end" })
  end
  if labels.y then
    self:text(left, top - 10, labels.y, { size = 12, fill = draw.text, anchor = "start" })
  end
  return self
end

local function svg(canvas)
  local w, h = coordinate(canvas.width), coordinate(canvas.height)
  local frames = #canvas.frames
  local parts = {
    '<svg xmlns="http://www.w3.org/2000/svg" width="', w, '" height="', h, '" viewBox="0 0 ', w, " ", h,
    '" role="img" font-family="', fonts.sans, '" font-size="12">',
  }
  if canvas.title then
    parts[#parts + 1] = "<title>" .. xml(canvas.title) .. "</title>"
  end
  if canvas.description then
    parts[#parts + 1] = "<desc>" .. xml(canvas.description) .. "</desc>"
  end
  parts[#parts + 1] = "<style>text{font-variant-numeric:tabular-nums}" .. stylesheet
  if frames > 1 then
    local seconds = frames / canvas.fps
    parts[#parts + 1] = string.format(
      "@keyframes play{to{transform:translateX(-%spx)}}.strip{animation:play %.4fs steps(%d) infinite}"
        .. "@media(prefers-reduced-motion:reduce){.strip{animation:none;transform:translateX(-%spx)}}",
      coordinate(canvas.width * frames), seconds, frames, coordinate(canvas.width * (frames - 1)))
  end
  parts[#parts + 1] = "</style>"
  if canvas.background then
    parts[#parts + 1] = '<rect width="' .. w .. '" height="' .. h .. '" fill="' .. xml(canvas.background) .. '"/>'
  end
  parts[#parts + 1] = table.concat(canvas.base)
  if frames > 0 then
    parts[#parts + 1] = '<clipPath id="frame"><rect width="' .. w .. '" height="' .. h .. '"/></clipPath>'
    parts[#parts + 1] = frames > 1 and '<g class="strip">' or "<g>"
    for index, frame in ipairs(canvas.frames) do
      parts[#parts + 1] = '<g transform="translate(' .. coordinate(canvas.width * (index - 1))
        .. ' 0)"><g clip-path="url(#frame)">' .. table.concat(frame) .. "</g></g>"
    end
    parts[#parts + 1] = "</g>"
  end
  parts[#parts + 1] = "</svg>"
  return table.concat(parts)
end

function Canvas:svg()
  return svg(self)
end

-- The notebook helpers ------------------------------------------------------------

local function form(name)
  return function()
    raw.error("mori." .. name .. " is a cell of its own, such as `local x = mori." .. name .. "(…)`", 2)
  end
end

mori = {
  live = form("live"),
  load = form("load"),
  export = function()
    raw.error("mori.export is a cell of its own, such as `mori.export(x)`", 2)
  end,
}

--- Markup that displays as HTML.
function mori.html(text)
  return setmetatable({ mimetype = "text/html", data = tostring(text) }, Media)
end

--- Text that displays as Markdown.
function mori.md(text)
  return setmetatable({ mimetype = "text/markdown", data = tostring(text) }, Media)
end

--- Marks `rows` as records whose columns display and export in the order of `columns`.
function mori.records(rows, columns)
  return setmetatable(rows, { __name = "records", columns = columns })
end

-- Entry points --------------------------------------------------------------------

local ENV = { __index = _G }

local function lines(text)
  local found = {}
  for line in text:gmatch("[^\n]+") do
    found[#found + 1] = line
  end
  return found
end

-- The display of a value as media. A table of rows goes to the host, which draws it.
local function display(value)
  if value == nil then
    return "null"
  end
  local meta = getmetatable(value)
  if meta == Canvas then
    return string.format('{"mimetype":"image/svg+xml","data":%s}', jsonString(svg(value)))
  elseif meta == Media then
    return string.format('{"mimetype":%s,"data":%s}', jsonString(value.mimetype), jsonString(value.data))
  end
  local kind = type(value)
  if kind == "string" then
    return string.format('{"mimetype":"text/plain","data":%s}', jsonString(value))
  elseif kind == "number" or kind == "boolean" then
    return string.format('{"mimetype":"text/plain","data":%s}', jsonString(number(value) or spelled(value)))
  elseif kind == "table" then
    if isRecords(value) then
      sendRows(value)
      return "null"
    end
    return string.format('{"mimetype":"application/json","data":%s}',
      jsonString(encode(value, false, { depth = 8, items = 200 })))
  end
  return string.format('{"mimetype":"text/plain","data":%s}', jsonString(preview(value)))
end

-- The cell frames of an error's stack, innermost first. Only the innermost levels
-- are read, since each lookup walks the stack and a runaway recursion is deep.
local function frames(chunkname)
  local found, line = {}, nil
  for level = 3, 66 do
    local info = debug.getinfo(level, "Sln")
    if info == nil then
      break
    end
    local label = info.source:match("^=cell:(.*)$")
    if label ~= nil and info.currentline > 0 then
      found[#found + 1] = "    at " .. label .. ", line " .. info.currentline
        .. (info.name and (" in " .. info.name) or "")
      if line == nil and info.source == "=" .. chunkname then
        line = info.currentline
      end
    end
  end
  return found, line
end

local function failure(message, traceback, line)
  return string.format('{"status":"failed","name":"LuaError","message":%s,"traceback":%s,"line":%s}',
    jsonString(message), jsonString(traceback), line and tostring(line) or "null")
end

local function snapshot(value)
  local ok, text = raw.pcall(encode, value, false, { depth = 32, raw = true })
  return ok and text or tostring(value)
end

-- What a compiled chunk returns first when it ends normally, as opposed to a `return`
-- inside a top-level block.
local MARK = {}

--- Evaluates a compiled cell, binding `outputs` from the table it returns.
local function evaluate(source, chunkname, inputs, outputs, track)
  local env = setmetatable({}, ENV)
  for _, name in ipairs(lines(inputs)) do
    env[name] = NS[name]
  end
  local tracked = lines(track)
  local before = {}
  for index, name in ipairs(tracked) do
    before[index] = snapshot(NS[name])
  end
  local chunk, problem = load(source, "=" .. chunkname, "t", env)
  if chunk == nil then
    local line = tonumber(problem:match("^cell:[^:]*:(%d+):"))
    local message = problem:gsub("^cell:[^:]*:%d+: ", "")
    return failure(message, "LuaError: " .. message, line), "[]"
  end
  local caught
  raw.sethook(hook, "", HOOK_COUNT)
  local ok, mark, defs, out = raw.xpcall(chunk, function(message)
    if message == INTERRUPTED then
      return message
    end
    local found, line = frames(chunkname)
    local text = type(message) == "string" and message or tostring(message)
    text = text:gsub("^cell:[^:]*:%d+: ", "")
    caught = { message = text, frames = found, line = line }
    return message
  end, MARK, raw.pack)

  -- A `return` inside a top-level block ends the cell before it captures its names, so
  -- its first value is the output and the names it defines bind nil.
  local value
  if ok and mark ~= MARK then
    value, defs = mark, {}
  elseif ok and out ~= nil and out.n > 0 then
    value = out[1]
  end

  -- The display and the previews may run the cell's metamethods, so the hook stays on.
  local shown, media, variables
  if ok then
    shown, media, variables = raw.pcall(function()
      local media = display(value)
      local variables = {}
      for _, name in ipairs(lines(outputs)) do
        variables[#variables + 1] = variable(name, defs[name])
      end
      return media, variables
    end)
  end
  raw.sethook()

  local updated = {}
  for index, name in ipairs(tracked) do
    if snapshot(NS[name]) ~= before[index] then
      updated[#updated + 1] = variable(name, NS[name])
    end
  end
  updated = "[" .. table.concat(updated, ",") .. "]"
  if not ok or not shown then
    local thrown = ok and media or mark
    if thrown == INTERRUPTED or stopped() then
      return '{"status":"cancelled"}', updated
    end
    caught = ok and { message = tostring(thrown), frames = {}, line = nil }
      or caught
      or { message = tostring(thrown), frames = {}, line = nil }
    local traceback = "LuaError: " .. caught.message
    if #caught.frames > 0 then
      traceback = traceback .. "\n" .. table.concat(caught.frames, "\n")
    end
    return failure(caught.message, traceback, caught.line), updated
  end
  for _, name in ipairs(lines(outputs)) do
    NS[name] = defs[name]
  end
  return string.format('{"status":"succeeded","output":%s,"variables":[%s]}', media,
    table.concat(variables, ",")), updated
end

--- Evaluates a compiled cell as `evaluate` does, answering one JSON object with the
--- execution's result and the tracked values it changed.
local function run(source, chunkname, inputs, outputs, track)
  local result, updated = evaluate(source, chunkname, inputs, outputs, track)
  return '{"result":' .. result .. ',"updated":' .. updated .. "}"
end

--- Binds `name` to the value a Lua literal spells, as an import or a live commit does.
local function bind(name, literal)
  local chunk, problem = load("return " .. literal, "=value", "t", { __records = mori.records })
  if chunk == nil then
    return failure(problem, "LuaError: " .. problem, nil)
  end
  local value = chunk()
  NS[name] = value
  return variable(name, value)
end

--- Encodes the value bound to `name` as JSON, or explains why it cannot cross. For
--- `rows`, it also writes numbers that are not finite and integers beyond doubles.
local function export(name, rows)
  local ok, text = raw.pcall(encode, NS[name], true, { nan = rows and NAN })
  if ok then
    return '{"json":' .. jsonString(text) .. "}"
  end
  local message = type(text) == "table" and text.refusal or tostring(text)
  return '{"refusal":' .. jsonString(message) .. "}"
end

local function forget(names)
  for _, name in ipairs(lines(names)) do
    NS[name] = nil
  end
end

local function bound(name)
  return NS[name] ~= nil
end

return run, bind, export, forget, bound
