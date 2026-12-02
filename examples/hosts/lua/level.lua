-- Change the dimensions of the landing platform while level design is running.
local width = 160

function controls()
    return { { id = "width", value = width, min = 40, max = 300, step = 5 } }
end

function configure(name, value)
    assert(name == "width")
    width = value
end

function draw()
    local left, right = 176 - width / 2, 176 + width / 2
    return string.format([[<svg xmlns="http://www.w3.org/2000/svg" width="528" height="213" viewBox="0 0 352 142" role="img" aria-labelledby="title description">
      <title id="title">Landing platform, %g units wide</title>
      <desc id="description">The platform is centered at 160. Its left and right edges are at %g and %g on a 320-unit level.</desc>
      <style>
        text{font:13px system-ui,sans-serif;fill:#3b3e47;font-variant-numeric:tabular-nums}
        .label{font-weight:600;fill:#111a4a}
      </style>
      <rect width="352" height="142" fill="#fff"/>
      <text class="label" x="16" y="17">Platform width</text>
      <path fill="#f4f7f7" d="M16 26h320v65H16z"/>
      <path stroke="#d7dee0" stroke-dasharray="3 4" d="M176 26v65"/>
      <text x="176" y="47" text-anchor="middle">%.6g units</text>
      <path d="M%.3f 60H%.3fM%.3f 55v10M%.3f 55v10" fill="none" stroke="#397c73"/>
      <rect x="%.3f" y="74" width="%.3f" height="12" rx="2" fill="#08675c"/>
      <path stroke="#8b999b" fill="none" d="M16 91h320M16 91v5M96 91v5M176 91v5M256 91v5M336 91v5"/>
      <g text-anchor="middle"><text x="16" y="111">0</text><text x="96" y="111">80</text><text x="176" y="111">160</text><text x="256" y="111">240</text><text x="336" y="111">320</text></g>
      <text x="176" y="134" text-anchor="middle">Level position (units)</text>
    </svg>]], width, left - 16, right - 16, width, left, right, left, right, left, width)
end
