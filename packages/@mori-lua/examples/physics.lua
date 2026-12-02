-- @cell intro {"hide_code":true}
mori.md([[
# Bouncing balls

Balls drop into a box and bounce off the walls, the floor, and each other.
`gravity` and `radius` are live inputs: drag them under **Inputs** and the
simulation, the animation, and the plots below run again while the code stays
as it is. `balls` and `restitution` are source parameters, so changing one
edits the `box` cell.
]])

-- @cell gravity
local gravity = mori.live(240, { min = 40, max = 800, step = 10 })

-- @cell radius
local radius = mori.live(12, { min = 4, max = 36, step = 1 })

-- @cell box
local balls, restitution = 7, 0.86

-- @cell simulate
-- Steps every ball with a fixed time step and records every fourth step, so four
-- seconds of motion become 120 frames at 30 per second.
local width, height = 640, 280

local function simulate(count, g, r, e)
  local seed = 11
  local function random()
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  end

  local state = {}
  for i = 1, count do
    state[i] = {
      x = r + random() * (width - 2 * r),
      y = r + random() * height * 0.45,
      vx = (random() - 0.5) * 260,
      vy = 0,
      bounces = 0,
      fastest = 0,
    }
  end

  local dt, frames = 1 / 120, {}
  for step = 1, 480 do
    for _, b in ipairs(state) do
      b.vy = b.vy + g * dt
      b.x, b.y = b.x + b.vx * dt, b.y + b.vy * dt
      if b.y > height - r then
        b.y = height - r
        if b.vy > 30 then
          b.bounces = b.bounces + 1
        end
        b.vy = b.vy > 30 and -b.vy * e or 0
        b.vx = b.vx * 0.995
      elseif b.y < r then
        b.y, b.vy = r, math.abs(b.vy) * e
      end
      if b.x < r then
        b.x, b.vx = r, math.abs(b.vx) * e
      elseif b.x > width - r then
        b.x, b.vx = width - r, -math.abs(b.vx) * e
      end
    end

    -- Equal masses exchange the part of their velocity along the line between them.
    for i = 1, count do
      for j = i + 1, count do
        local a, b = state[i], state[j]
        local dx, dy = b.x - a.x, b.y - a.y
        local distance = math.sqrt(dx * dx + dy * dy)
        if distance > 0 and distance < 2 * r then
          local nx, ny = dx / distance, dy / distance
          local push = (2 * r - distance) / 2
          a.x, a.y, b.x, b.y = a.x - nx * push, a.y - ny * push, b.x + nx * push, b.y + ny * push
          local closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
          if closing < 0 then
            local impulse = -(1 + e) * closing / 2
            a.vx, a.vy = a.vx - impulse * nx, a.vy - impulse * ny
            b.vx, b.vy = b.vx + impulse * nx, b.vy + impulse * ny
          end
        end
      end
    end

    for _, b in ipairs(state) do
      b.fastest = math.max(b.fastest, math.sqrt(b.vx * b.vx + b.vy * b.vy))
    end
    if step % 4 == 0 then
      local frame = {}
      for i, b in ipairs(state) do
        frame[i] = { x = b.x, y = b.y }
      end
      frames[#frames + 1] = frame
    end
  end
  return frames, state
end

local frames, final = simulate(balls, gravity, radius, restitution)

-- @cell scene
local c = draw.canvas(width, height + 34, {
  title = string.format("Bouncing balls at gravity %g", gravity),
  description = string.format(
    "%d balls of radius %g units in a %d by %d box, losing %d%% of their speed at each bounce.",
    balls, radius, width, height, math.floor((1 - restitution) * 100 + 0.5)),
})
c:rect(0, 0, width, height, { fill = "#f7f8fa" })
for x = 80, width - 1, 80 do
  c:line(x, 0, x, height, { stroke = draw.grid, dash = "2 4" })
end
c:line(0, height, width, height, { stroke = draw.muted, width = 1.5 })
c:text(0, height + 22, string.format("gravity %g u/s²", gravity), { fill = draw.ink, weight = 600 })
c:text(130, height + 22, string.format("radius %g u", radius), { fill = draw.ink, weight = 600 })
c:text(width, height + 22, string.format("%d frames at 30 fps", #frames), { fill = draw.muted, anchor = "end" })

for index, frame in ipairs(frames) do
  c:frame()
  for i, b in ipairs(frame) do
    local trail = {}
    for back = math.max(1, index - 7), index do
      local p = frames[back][i]
      trail[#trail + 1] = { p.x, p.y }
    end
    local color = draw.palette[(i - 1) % #draw.palette + 1]
    if #trail > 1 then
      c:path(trail, { stroke = color, width = radius * 0.7, opacity = 0.18, round = true })
    end
    c:circle(b.x, height - 1, radius * 0.9 * (0.35 + 0.65 * b.y / height), { fill = draw.ink, opacity = 0.06 })
    c:circle(b.x, b.y, radius, { fill = color })
  end
end
c

-- @cell heights
local plot = draw.canvas(width, 240, {
  title = "Height of each ball over four seconds",
  description = "Each line follows one ball's height above the floor.",
})
local x = draw.scale(0, 4, 48, width - 12)
local y = draw.scale(0, height - radius, 200, 24)
plot:axes(x, y, { x = "seconds", y = "height above the floor", grid = true })
for i = 1, balls do
  local line = {}
  for index, frame in ipairs(frames) do
    line[index] = { x(index / 30), y(height - radius - frame[i].y) }
  end
  plot:path(line, { stroke = draw.palette[(i - 1) % #draw.palette + 1], width = 1.5, round = true })
end
plot

-- @cell summary
local summary = {}
for i, b in ipairs(final) do
  summary[i] = {
    ball = i,
    bounces = b.bounces,
    fastest = math.floor(b.fastest + 0.5),
    resting = height - radius - b.y < 1,
  }
end
mori.records(summary, { "ball", "bounces", "fastest", "resting" })
