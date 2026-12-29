# @cell sales
@fieldwise_init
struct Sale(Copyable, Movable):
    var region: String
    var units: Int
    var price: Optional[Float64]

var sales = [
    Sale(String("north"), 120, Optional(1.5)),
    Sale(String("south"), 80, Optional[Float64](None)),
    Sale(String("east"), 150, Optional(2.5)),
]
sales

# @cell shares
@fieldwise_init
struct Share(Copyable, Movable):
    var region: String
    var share: Float64
    var priced: Bool

var total = 0
for row in sales:
    total += row.units

var shares = List[Share]()
for row in sales:
    shares.append(Share(row.region.copy(), Float64(row.units) / Float64(total), Bool(row.price)))
shares
