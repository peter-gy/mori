-- A ball in a vertical shaft with elastic collisions at the floor and ceiling.
local gravity, radius = 240, 12
local floor = 160
local top, top_speed, descent, epoch

-- Between collisions, v² = v₀² + 2gΔy. Each return trip retraces the descent.
local function launch(y, v, seconds)
    y = math.max(radius, math.min(y, floor - radius))
    local apex = y - v * v / (2 * gravity)
    top = math.max(radius, apex)
    top_speed = math.sqrt(2 * gravity * (top - apex))
    local bottom_speed = math.sqrt(2 * gravity * (floor - radius - apex))
    descent = (bottom_speed - top_speed) / gravity
    local offset = (math.abs(v) - top_speed) / gravity
    epoch = seconds - (v < 0 and 2 * descent - offset or offset)
end

function position(seconds)
    if descent == 0 then return top, 0 end
    local t = (seconds - epoch) % (2 * descent)
    local rising = t >= descent
    local dt = rising and 2 * descent - t or t
    local v = top_speed + gravity * dt
    return top + (top_speed + v) * dt / 2, rising and -v or v
end

launch(40, 0, 0)

function controls()
    return {
        { id = "gravity", value = gravity, min = 40, max = 800, step = 10 },
        { id = "radius", value = radius, min = 4, max = 36, step = 1 }
    }
end

function configure(name, value, seconds)
    local y, v = position(seconds)
    if name == "gravity" then
        gravity = value
    elseif name == "radius" then
        radius = value
    end
    launch(y, v, seconds)
end

function draw(seconds)
    local period = 2 * descent
    local keyframes, curve = {}, {}
    local chart_x, chart_width = 126, 203
    local scale = 0.78
    local function screen_y(t)
        return 26 + scale * position(t)
    end
    local initial_y = screen_y(seconds)
    for i = 0, 80 do
        local fraction = i / 80
        local y = screen_y(seconds + fraction * period)
        keyframes[#keyframes + 1] = string.format(
            "%.2f%%{transform:translateY(%.3fpx)}", 100 * fraction, y - initial_y)
        curve[#curve + 1] = string.format("%.3f,%.3f", chart_x + chart_width * fraction, y)
    end
    return string.format([[<svg xmlns="http://www.w3.org/2000/svg" width="528" height="315" viewBox="0 0 352 210" role="img" aria-labelledby="title description">
      <title id="title">Bouncing ball at gravity %g</title>
      <desc id="description">Radius %g units. The ball and height trace follow the same trajectory. One bounce takes %.2f seconds.</desc>
      <style>
        text{font:13px system-ui,sans-serif;fill:#3b3e47;font-variant-numeric:tabular-nums}
        .label{font-weight:600;fill:#111a4a}
        @keyframes fall{%s}
        @keyframes sweep{to{transform:translateX(%dpx)}}
        @media(prefers-reduced-motion:no-preference){
          .ball,.marker{animation:fall %.6fs linear infinite}
          .scan{animation:sweep %.6fs linear infinite}
        }
      </style>
      <rect width="352" height="210" fill="#fff"/>
      <text class="label" x="12" y="17">Ball</text>
      <text class="label" x="%d" y="17">Height over one bounce</text>
      <path fill="#f4f7f7" d="M12 26h84v125H12z"/>
      <path stroke="#d7dee0" fill="none" d="M54 26v125M126 26h203M126 88h203" stroke-dasharray="3 4"/>
      <path stroke="#8b999b" fill="none" d="M12 151h84M126 26v125h203"/>
      <circle class="ball" cx="54" cy="%.3f" r="%.3f" fill="#08675c"/>
      <polyline points="%s" fill="none" stroke="#397c73" stroke-width="1.6" stroke-linejoin="round"/>
      <g class="scan"><circle class="marker" cx="%d" cy="%.3f" r="3.5" fill="#06483f" stroke="#fff" stroke-width="1.3"/></g>
      <text x="12" y="168">Floor</text>
      <text x="%d" y="168">0 s</text>
      <text x="329" y="168" text-anchor="end">%.2f s</text>
      <text x="12" y="199">Gravity <tspan class="label">%.6g u/s²</tspan></text>
      <text x="188" y="199">Radius <tspan class="label">%.6g u</tspan></text>
    </svg>]], gravity, radius, period, table.concat(keyframes), chart_width,
        period, period, chart_x, initial_y, radius * scale,
        table.concat(curve, " "), chart_x, initial_y, chart_x, period, gravity, radius)
end
