# @cell rate
var rate = mori.live(2.0, min=0.5, max=10.0, step=0.5, label="Growth rate")

# @cell samples
@fieldwise_init
struct Point(Copyable, Movable):
    var step: Int
    var value: Float64

var points = List[Point]()
for step in range(5):
    points.append(Point(step, Float64(step) * rate))
points

# @cell summary
var total = 0.0
for pt in points:
    total += pt.value
String("Total across ") + String(len(points)) + String(" steps: ") + String(total)
