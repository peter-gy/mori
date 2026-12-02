-- @cell intro {"hide_code":true}
mori.md([[
# Cellular automata

An elementary automaton grows a row of cells from one live cell: each cell's next
state depends on itself and its two neighbours, and the eight bits of `rule` list
the outcome for each neighbourhood. Drag `rule` under **Inputs** to step through
all 256 rules. Rule 30 is chaotic, rule 90 draws a Sierpiński triangle, and rule
110 is Turing complete.

Below it, Conway's Game of Life runs on a torus from a random soup whose `density`
and `seed` are live inputs too.
]])

-- @cell rule
local rule = mori.live(30, { min = 0, max = 255, step = 1 })

-- @cell size
local cells, generations = 161, 90

-- @cell history
local history = { {} }
for i = 1, cells do
  history[1][i] = i == (cells + 1) // 2 and 1 or 0
end
for g = 2, generations do
  local previous, row = history[g - 1], {}
  for i = 1, cells do
    local pattern = (previous[i - 1] or 0) * 4 + previous[i] * 2 + (previous[i + 1] or 0)
    row[i] = (rule >> pattern) & 1
  end
  history[g] = row
end

-- @cell pattern
local zoom = 4
local legend = 58
local c = draw.canvas(cells * zoom, legend + generations * zoom, {
  title = "Rule " .. rule,
  description = string.format("%d generations of elementary rule %d grown from one live cell.", generations, rule),
})

-- The eight neighbourhoods, from 111 down to 000, with the cell each one makes.
local box, gap = 9, (cells * zoom - 8 * 3 * 9) / 8
for n = 0, 7 do
  local pattern = 7 - n
  local left = gap / 2 + n * (3 * box + gap)
  for bit = 0, 2 do
    local on = (pattern >> (2 - bit)) & 1 == 1
    c:rect(left + bit * box, 8, box - 1, box - 1, { fill = on and draw.ink or "#e9ebf0" })
  end
  local born = (rule >> pattern) & 1 == 1
  c:rect(left + box, 8 + box + 2, box - 1, box - 1, { fill = born and draw.palette[1] or "#e9ebf0" })
  c:text(left + 1.5 * box, 46, tostring((rule >> pattern) & 1), { size = 10, fill = draw.muted, anchor = "middle" })
end

c:pixels(0, legend, cells * zoom, generations * zoom, cells, generations, function(col, row)
  if history[row][col] == 0 then
    return "#f7f8fa"
  end
  return draw.ramp(0.15 + 0.7 * row / generations)
end)
c

-- @cell density
local density = mori.live(0.32, { min = 0.05, max = 0.8, step = 0.01 })

-- @cell seed
local seed = mori.live(42, { min = 1, max = 999, step = 1 })

-- @cell life
-- Each generation counts the eight neighbours of every cell on a wrapping grid.
local columns, rows, steps = 72, 44, 120
local state = seed
local function random()
  state = (state * 1103515245 + 12345) % 2147483648
  return state / 2147483648
end

local grid = {}
for r = 1, rows do
  grid[r] = {}
  for c = 1, columns do
    grid[r][c] = random() < density and 1 or 0
  end
end

-- `age` counts generations since a cell was born, and goes negative after it dies.
local ages, population = {}, {}
local age = {}
for r = 1, rows do
  age[r] = {}
  for c = 1, columns do
    age[r][c] = grid[r][c] == 1 and 1 or -99
  end
end

for generation = 1, steps do
  local snapshot, alive = {}, 0
  for r = 1, rows do
    local line = {}
    for c = 1, columns do
      line[c] = age[r][c]
      alive = alive + grid[r][c]
    end
    snapshot[r] = line
  end
  ages[generation], population[generation] = snapshot, alive

  local following = {}
  for r = 1, rows do
    local above, below = grid[(r - 2) % rows + 1], grid[r % rows + 1]
    local here = grid[r]
    local out = {}
    for c = 1, columns do
      local left, right = (c - 2) % columns + 1, c % columns + 1
      local n = above[left] + above[c] + above[right] + here[left] + here[right]
        + below[left] + below[c] + below[right]
      local live = (n == 3 or n == 2 and here[c] == 1) and 1 or 0
      out[c] = live
      local was = age[r][c]
      age[r][c] = live == 1 and (was > 0 and was + 1 or 1) or (was > 0 and -1 or was - 1)
    end
    following[r] = out
  end
  grid = following
end

-- @cell board
local cell = 7
local board = draw.canvas(columns * cell, rows * cell + 30, {
  title = string.format("Game of Life from density %g and seed %d", density, seed),
  description = string.format("%d generations on a %d by %d torus.", steps, columns, rows),
  fps = 12,
})
board:text(0, rows * cell + 20, string.format("density %g  seed %d", density, seed), { fill = draw.ink, weight = 600 })

local fading = { "#9ccfc3", "#c3e2da", "#dfeeea", "#edf5f3" }
for generation, snapshot in ipairs(ages) do
  board:frame()
  board:pixels(0, 0, columns * cell, rows * cell, columns, rows, function(c, r)
    local a = snapshot[r][c]
    if a > 0 then
      return a == 1 and "#2aa38c" or "#167e6c"
    end
    return fading[-a] or "#f7f8fa"
  end)
  board:text(columns * cell, rows * cell + 20, string.format("generation %d of %d", generation, steps),
    { fill = draw.muted, anchor = "end" })
end
board

-- @cell trend
local plot = draw.canvas(columns * cell, 180, {
  title = "Population by generation",
  description = string.format("The soup starts with %d live cells and ends with %d.", population[1], population[steps]),
})
local _, most = draw.extent(population)
local x = draw.scale(1, steps, 48, columns * cell - 12)
local y = draw.scale(0, math.max(most, 1), 144, 20)
plot:axes(x, y, { x = "generation", y = "live cells", grid = true })
local line = {}
for generation, count in ipairs(population) do
  line[generation] = { x(generation), y(count) }
end
plot:path(line, { stroke = draw.palette[1], width = 2, round = true })
plot:circle(x(steps), y(population[steps]), 3.5, { fill = draw.palette[1] })
plot
