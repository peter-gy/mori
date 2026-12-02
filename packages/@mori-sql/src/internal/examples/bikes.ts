/**
 * Riverton bike share, a fictional city's docked bikes, as a DuckDB database.
 *
 * Half a year of trips between 96 stations in eight districts, with the bikes, the
 * members, daily weather, and the maintenance log. Members commute from the
 * residential districts into the centre in the morning and back in the evening, rain
 * and cold keep riders home, and electric bikes take the hill.
 *
 * @module
 */
import * as Notebook from "./notebook.ts";
import { Random, round } from "./random.ts";
import { byTime } from "./load.ts";
import type { Database, Value } from "./load.ts";

const first = Date.UTC(2025, 3, 1);
const days = 183;
const day = 86_400_000;
const centre = { lat: 53.552, lon: 9.994 };

interface District {
  readonly name: string;
  /** Kilometres east and north of the centre. */
  readonly x: number;
  readonly y: number;
  readonly elevation: number;
  /** Where commuters live, where they work, and where people go on a day out. */
  readonly home: number;
  readonly work: number;
  readonly leisure: number;
}

const districts: ReadonlyArray<District> = [
  { name: "Old Town", x: 0, y: 0, elevation: 12, home: 0.5, work: 1.6, leisure: 1.2 },
  {
    name: "Market",
    x: 1.4,
    y: -0.6,
    elevation: 10,
    home: 0.6,
    work: 1.4,
    leisure: 0.9,
  },
  {
    name: "Station Quarter",
    x: -1.2,
    y: -1.1,
    elevation: 14,
    home: 0.5,
    work: 1.3,
    leisure: 0.4,
  },
  { name: "Harbor", x: 0.6, y: -2.4, elevation: 3, home: 0.4, work: 1.1, leisure: 1.5 },
  {
    name: "University",
    x: -2.4,
    y: 1.3,
    elevation: 25,
    home: 1.2,
    work: 0.9,
    leisure: 0.6,
  },
  {
    name: "Riverside",
    x: 2.9,
    y: 1.1,
    elevation: 6,
    home: 1.6,
    work: 0.3,
    leisure: 0.8,
  },
  {
    name: "Hillcrest",
    x: -0.8,
    y: 3.4,
    elevation: 96,
    home: 1.5,
    work: 0.2,
    leisure: 0.5,
  },
  {
    name: "Parkside",
    x: 3.2,
    y: -2.2,
    elevation: 18,
    home: 0.8,
    work: 0.2,
    leisure: 1.6,
  },
];

const streets = [
  "Linden",
  "Mill",
  "Canal",
  "Chapel",
  "Granary",
  "Ferry",
  "Rope",
  "Cooper",
  "Saltmarket",
  "Bell",
  "Orchard",
  "Tanner",
  "Weir",
  "Lantern",
  "Quarry",
  "Rowan",
];
const suffixes = ["Street", "Square", "Bridge", "Gate", "Lane", "Corner"];

const hours = (
  peaks: ReadonlyArray<readonly [number, number, number]>,
  floor: number,
) =>
  Array.from(
    { length: 24 },
    (_, hour) =>
      [
        hour,
        floor * (hour < 6 ? 0.05 : hour >= 22 ? 0.5 : 1) +
          peaks.reduce(
            (sum, [at, width, height]) =>
              sum + height * Math.exp(-((hour - at) ** 2) / (2 * width ** 2)),
            0,
          ),
      ] as const,
  );

const profiles = {
  weekdayMember: hours(
    [
      [8, 0.9, 10],
      [17.5, 1.2, 9],
      [12.5, 1.5, 2],
    ],
    0.8,
  ),
  weekdayCasual: hours(
    [
      [13, 2.5, 4],
      [18, 2, 2.5],
    ],
    0.5,
  ),
  weekendMember: hours(
    [
      [11, 2.5, 4],
      [16, 2.5, 4],
    ],
    0.6,
  ),
  weekendCasual: hours([[14, 2.8, 6]], 0.4),
};

const kilometres = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/** Generates every table of the bike share. */
function database(): Database {
  const random = new Random(20_250_401);

  const stations = districts.flatMap((district, d) =>
    Array.from({ length: 12 }, (_, index) => {
      const angle = random.uniform(0, 2 * Math.PI);
      const radius = 0.15 + 0.9 * Math.sqrt(random.next());
      const x = district.x + radius * Math.cos(angle);
      const y = district.y + radius * Math.sin(angle);

      return {
        id: (d + 1) * 100 + index + 1,
        name:
          streets[(d * 5 + index) % streets.length] +
          " " +
          suffixes[(index * 7 + d) % suffixes.length],
        district,
        x,
        y,
        capacity: random.pick([15, 18, 20, 24, 24, 30, 36, 40]),
        elevation: Math.round(
          district.elevation + random.normal(0, district.elevation > 50 ? 14 : 3),
        ),
      };
    }),
  );
  const named = new Set<string>();
  for (const station of stations) {
    if (named.has(station.name)) {
      station.name = station.district.name + " " + station.name;
    }
    named.add(station.name);
  }
  const inDistrict = new Map(
    districts.map((district) => [
      district,
      stations.flatMap((station) =>
        station.district === district ? [[station, station.capacity] as const] : [],
      ),
    ]),
  );

  const bikes = Array.from({ length: 1400 }, (_, index) => ({
    id: index + 1,
    electric: index % 20 < 7,
    commissioned: new Date(Date.UTC(2021, 0, 1) + random.int(0, 1400) * day),
  }));
  const classic = bikes.filter((bike) => !bike.electric);
  const electric = bikes.filter((bike) => bike.electric);

  const members = Array.from({ length: 9000 }, (_, index) => {
    const plan = random.weighted([
      ["annual", 0.55],
      ["monthly", 0.3],
      ["student", 0.15],
    ] as const);
    const home = random.weighted(
      districts.map((district) => [district, district.home] as const),
    );

    return {
      id: index + 1,
      plan,
      home,
      birthYear: plan === "student" ? random.int(1999, 2006) : random.int(1955, 2004),
      joined: new Date(Date.UTC(2019, 0, 1) + random.int(0, 2280) * day),
      activity: random.lognormal(1, 0.8),
    };
  });
  const pickMember = random.sampler(
    members.map((member) => [member, member.activity] as const),
  );

  const weather: Array<Array<Value>> = [];
  const tripRows: Array<Array<Value>> = [];
  let tripId = 1;

  for (let index = 0; index < days; index++) {
    const date = new Date(first + index * day);
    const weekday = date.getUTCDay() !== 0 && date.getUTCDay() !== 6;
    const seasonal = 17 - 8 * Math.cos(((index + 30) / 365) * 2 * Math.PI);
    const temp = round(seasonal + random.normal(0, 3.2), 1);
    const rain = random.chance(0.36) ? round(random.exponential(4.5), 1) : 0;
    const wind = round(Math.max(2, random.lognormal(14, 0.4)), 1);
    weather.push([date, temp, rain, wind]);

    const demand =
      (weekday ? 590 : 470) *
      Math.exp(-0.07 * rain) *
      (1 + 0.035 * (temp - 16)) *
      Math.exp(-0.006 * Math.max(0, wind - 20));
    const count = random.poisson(Math.max(40, demand));

    for (let trip = 0; trip < count; trip++) {
      const member = random.chance(weekday ? 0.72 : 0.5 - 0.02 * Math.min(rain, 10));
      const profile = weekday
        ? member
          ? profiles.weekdayMember
          : profiles.weekdayCasual
        : member
          ? profiles.weekendMember
          : profiles.weekendCasual;
      const hour = random.weighted(profile);
      const rider = member ? pickMember() : null;
      const commute =
        member &&
        weekday &&
        ((hour >= 6 && hour <= 9) || (hour >= 16 && hour <= 19)) &&
        random.chance(0.8);

      let from: District;
      let to: District;
      if (commute && hour <= 9) {
        from = rider?.home ?? random.pick(districts);
        to = random.weighted(districts.map((d) => [d, d.work] as const));
      } else if (commute) {
        from = random.weighted(districts.map((d) => [d, d.work] as const));
        to = rider?.home ?? random.pick(districts);
      } else {
        from = random.weighted(
          districts.map((d) => [d, d.leisure + (rider?.home === d ? 1 : 0)] as const),
        );
        to = random.weighted(
          districts.map(
            (d) =>
              [
                d,
                (weekday ? d.leisure + d.work * 0.5 : d.leisure * 1.5) *
                  Math.exp(-0.35 * kilometres(from, d)),
              ] as const,
          ),
        );
      }

      const start = random.weighted(inDistrict.get(from) ?? []);
      const roundTrip = !member && random.chance(0.12);
      const end = roundTrip ? start : random.weighted(inDistrict.get(to) ?? []);
      const climb = Math.max(0, end.elevation - start.elevation);
      const wantsElectric = random.chance(
        0.28 + Math.min(0.5, climb / 120) + (member ? 0 : 0.1),
      );
      const bike = random.pick(wantsElectric ? electric : classic);
      const distance = roundTrip
        ? random.lognormal(4.5, 0.5)
        : Math.max(0.3, kilometres(start, end) * random.uniform(1.15, 1.45));
      const speed =
        (bike.electric ? 18.5 : 14.5) *
        (member ? 1 : 0.78) *
        (bike.electric ? 1 : Math.max(0.55, 1 - climb / 200)) *
        (rain > 0 ? 0.95 : 1);
      const minutes = Math.max(
        2,
        (distance / speed) * 60 * random.lognormal(1, 0.18) +
          random.exponential(member ? 1.2 : 4),
      );
      const started = new Date(
        date.getTime() + hour * 3_600_000 + random.int(0, 3599) * 1000,
      );
      const ended = new Date(started.getTime() + Math.round(minutes * 60) * 1000);
      const price = member
        ? round(Math.max(0, minutes - 30) * 0.1 + (bike.electric ? 0.5 : 0))
        : round(1 + minutes * (bike.electric ? 0.25 : 0.15));

      tripRows.push([
        tripId++,
        bike.id,
        rider?.id ?? null,
        start.id,
        end.id,
        started,
        ended,
        round((ended.getTime() - started.getTime()) / 60_000, 1),
        round(distance, 2),
        price,
      ]);
    }
  }

  tripRows.sort(byTime(5));
  tripRows.forEach((row, index) => {
    row[0] = index + 1;
  });

  const issues = [
    ["flat tyre", 0.35],
    ["brakes", 0.2],
    ["chain", 0.15],
    ["lights", 0.12],
    ["dock lock", 0.08],
  ] as const;
  const maintenance: Array<Array<Value>> = [];
  for (const bike of bikes) {
    const faults = random.poisson(bike.electric ? 1.6 : 1.1);
    for (let n = 0; n < faults; n++) {
      maintenance.push([
        bike.id,
        new Date(first + random.uniform(0, days) * day),
        bike.electric && random.chance(0.3) ? "battery" : random.weighted(issues),
        round(random.lognormal(35, 0.5)),
      ]);
    }
  }
  maintenance.sort(byTime(1));

  return {
    schema: `
CREATE TABLE districts(name VARCHAR PRIMARY KEY, elevation_m INTEGER NOT NULL);
CREATE TABLE stations(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL UNIQUE, district VARCHAR NOT NULL REFERENCES districts(name), latitude DOUBLE NOT NULL, longitude DOUBLE NOT NULL, capacity INTEGER NOT NULL, elevation_m INTEGER NOT NULL);
CREATE TABLE bikes(id INTEGER PRIMARY KEY, kind VARCHAR NOT NULL, commissioned DATE NOT NULL);
CREATE TABLE members(id INTEGER PRIMARY KEY, plan VARCHAR NOT NULL, birth_year INTEGER, home_district VARCHAR REFERENCES districts(name), joined DATE NOT NULL);
CREATE TABLE weather(day DATE PRIMARY KEY, temperature_c DOUBLE NOT NULL, rain_mm DOUBLE NOT NULL, wind_kmh DOUBLE NOT NULL);
CREATE TABLE trips(id INTEGER PRIMARY KEY, bike_id INTEGER NOT NULL REFERENCES bikes(id), member_id INTEGER REFERENCES members(id), start_station_id INTEGER NOT NULL REFERENCES stations(id), end_station_id INTEGER NOT NULL REFERENCES stations(id), started_at TIMESTAMP NOT NULL, ended_at TIMESTAMP NOT NULL, duration_min DOUBLE NOT NULL, distance_km DOUBLE NOT NULL, price DECIMAL(6,2) NOT NULL);
CREATE TABLE maintenance(bike_id INTEGER NOT NULL REFERENCES bikes(id), logged_at TIMESTAMP NOT NULL, issue VARCHAR NOT NULL, cost DECIMAL(7,2) NOT NULL);
`,
    tables: [
      {
        name: "districts",
        rows: districts.map((district) => [district.name, district.elevation]),
      },
      {
        name: "stations",
        rows: stations.map((station) => [
          station.id,
          station.name,
          station.district.name,
          round(centre.lat + station.y / 111.2, 5),
          round(
            centre.lon + station.x / (111.2 * Math.cos((centre.lat * Math.PI) / 180)),
            5,
          ),
          station.capacity,
          station.elevation,
        ]),
      },
      {
        name: "bikes",
        rows: bikes.map((bike) => [
          bike.id,
          bike.electric ? "electric" : "classic",
          bike.commissioned,
        ]),
      },
      {
        name: "members",
        rows: members.map((member) => [
          member.id,
          member.plan,
          member.birthYear,
          member.home.name,
          member.joined,
        ]),
      },
      { name: "weather", rows: weather },
      { name: "trips", rows: tripRows },
      { name: "maintenance", rows: maintenance },
    ],
    views: `
CREATE VIEW trip_facts AS
SELECT t.id, t.started_at, t.ended_at, t.duration_min AS minutes,
  t.distance_km, t.price,
  hour(t.started_at) AS hour,
  isodow(t.started_at) <= 5 AS weekday,
  CASE WHEN t.member_id IS NULL THEN 'casual' ELSE 'member' END AS rider,
  b.kind AS bike,
  s.name AS start_station, s.district AS start_district,
  e.name AS end_station, e.district AS end_district,
  e.elevation_m - s.elevation_m AS climb_m,
  w.temperature_c, w.rain_mm
FROM trips t
JOIN bikes b ON b.id = t.bike_id
JOIN stations s ON s.id = t.start_station_id
JOIN stations e ON e.id = t.end_station_id
JOIN weather w ON w.day = t.started_at::DATE;

CREATE VIEW daily_demand AS
SELECT w.day, isodow(w.day) <= 5 AS weekday, w.temperature_c, w.rain_mm, w.wind_kmh,
  count(t.id) AS trips,
  count(t.member_id) AS member_trips,
  count(t.id) - count(t.member_id) AS casual_trips
FROM weather w LEFT JOIN trips t ON t.started_at::DATE = w.day
GROUP BY ALL ORDER BY w.day;

CREATE VIEW station_flows AS
SELECT s.id AS station_id, s.name AS station, s.district, s.capacity,
  hour(t.started_at) AS hour, isodow(t.started_at) <= 5 AS weekday,
  count(*) FILTER (WHERE t.start_station_id = s.id) AS departures,
  count(*) FILTER (WHERE t.end_station_id = s.id) AS arrivals
FROM stations s
JOIN trips t ON s.id IN (t.start_station_id, t.end_station_id)
GROUP BY ALL;

CREATE VIEW bike_health AS
SELECT b.id AS bike_id, b.kind, b.commissioned,
  count(DISTINCT t.id) AS trips,
  round(sum(t.distance_km), 1) AS distance_km,
  (SELECT count(*) FROM maintenance m WHERE m.bike_id = b.id) AS repairs
FROM bikes b LEFT JOIN trips t ON t.bike_id = b.id
GROUP BY ALL;
`,
  };
}

/** The notebook that walks through the bike share. */
const cells: ReadonlyArray<Notebook.Cell> = [
  Notebook.md(
    "intro",
    `
    # Riverton bike share

    Six months of a fictional city's docked bikes, from April to September 2025:
    about 100,000 trips between 96 stations in eight districts, 1,400 bikes, 9,000
    members, a daily weather record, and the maintenance log. The views
    \`trip_facts\`, \`daily_demand\`, \`station_flows\`, and \`bike_health\` join them
    for the queries below.

    Change a parameter under **Inputs** and the queries that read it run again.
    `,
  ),
  Notebook.md(
    "hours-note",
    `
    ## When the city rides

    Members commute, so weekdays show two sharp peaks. Casual riders spread across
    the afternoon. Switch \`weekdays_only\` off to fold weekends in.
    `,
  ),
  Notebook.parameter("weekdays_only", true),
  Notebook.query(
    "by_hour",
    `
    SELECT hour,
      count(*) FILTER (WHERE rider = 'member') AS member_trips,
      count(*) FILTER (WHERE rider = 'casual') AS casual_trips,
      round(median(minutes), 1) AS median_minutes
    FROM trip_facts
    WHERE weekday OR NOT {weekdays_only}
    GROUP BY hour ORDER BY hour
    `,
  ),
  Notebook.md(
    "docks-note",
    `
    ## Which docks run dry

    Between \`hour_from\` and \`hour_to\` on weekdays, a station that loses more bikes
    than it gains empties unless a van refills it. \`hours_to_empty\` assumes the
    dock starts half full.
    `,
  ),
  Notebook.parameter("hour_from", 7),
  Notebook.parameter("hour_to", 9),
  Notebook.query(
    "draining",
    `
    WITH span AS (
      SELECT station, district, capacity, sum(departures - arrivals) AS net
      FROM station_flows
      WHERE weekday AND hour BETWEEN {hour_from} AND {hour_to}
      GROUP BY ALL
    ), weekdays AS (
      SELECT count(*) AS days FROM weather WHERE isodow(day) <= 5
    )
    SELECT station, district, capacity,
      round(net / days / ({hour_to} - {hour_from} + 1), 2) AS net_loss_per_hour,
      round(capacity / 2 / (net / days / ({hour_to} - {hour_from} + 1)), 1) AS hours_to_empty
    FROM span, weekdays
    WHERE net > 0
    ORDER BY net_loss_per_hour DESC
    `,
  ),
  Notebook.md(
    "matrix-note",
    `
    ## Where the bikes go

    Weekday trips between districts in the same window, one row per origin.
    Residential districts empty into the centre in the morning. Move the window to
    the evening to see the flow reverse.
    `,
  ),
  Notebook.query(
    "flows",
    `
    PIVOT (
      SELECT start_district AS origin, end_district, count(*) AS trips
      FROM trip_facts
      WHERE weekday AND hour BETWEEN {hour_from} AND {hour_to}
      GROUP BY ALL
    )
    ON end_district IN ('Hillcrest', 'University', 'Riverside', 'Old Town', 'Market', 'Station Quarter', 'Harbor', 'Parkside')
    USING sum(trips)
    ORDER BY origin
    `,
  ),
  Notebook.md(
    "weather-note",
    `
    ## Rain and temperature

    Days with at least \`rain_mm\` of rain count as wet. Compare trips per day in each
    temperature band.
    `,
  ),
  Notebook.parameter("rain_mm", 2.0, "rain that makes a day wet"),
  Notebook.query(
    "weather_effect",
    `
    SELECT floor(temperature_c / 4) * 4 AS from_c,
      round(avg(trips) FILTER (WHERE rain_mm < {rain_mm})) AS dry_day_trips,
      round(avg(trips) FILTER (WHERE rain_mm >= {rain_mm})) AS wet_day_trips,
      count(*) FILTER (WHERE rain_mm >= {rain_mm}) AS wet_days,
      count(*) AS days
    FROM daily_demand
    WHERE weekday
    GROUP BY from_c ORDER BY from_c
    `,
  ),
  Notebook.md(
    "district-note",
    `
    ## Up the hill

    Every trip that starts or ends in \`district\`, with its climb. Hillcrest sits
    90 m above the river, so riders heading home pick electric bikes. Read the
    \`minutes\` and \`climb_m\` histograms in their headers, select a bar under
    \`bike\` to filter, and choose **Selection SQL** to keep the filter as a query.
    `,
  ),
  Notebook.parameter("district", "Hillcrest"),
  Notebook.query(
    "from_district",
    `
    SELECT t.id, t.started_at, t.duration_min AS minutes, t.distance_km, t.price,
      CASE WHEN t.member_id IS NULL THEN 'casual' ELSE 'member' END AS rider,
      b.kind AS bike,
      s.name AS start_station, s.district AS start_district,
      e.name AS end_station, e.district AS end_district,
      e.elevation_m - s.elevation_m AS climb_m
    FROM trips t
    JOIN bikes b ON b.id = t.bike_id
    JOIN stations s ON s.id = t.start_station_id
    JOIN stations e ON e.id = t.end_station_id
    WHERE s.district = {district} OR e.district = {district}
    ORDER BY t.started_at
    `,
  ),
  Notebook.query(
    "bike_choice",
    `
    SELECT CASE WHEN climb_m > 40 THEN 'uphill' WHEN climb_m < -40 THEN 'downhill' ELSE 'level' END AS terrain,
      count(*) AS trips,
      round(avg((bike = 'electric')::INTEGER), 3) AS electric_share,
      round(median(minutes), 1) AS median_minutes
    FROM from_district
    GROUP BY terrain ORDER BY terrain
    `,
  ),
  Notebook.md(
    "explore",
    `
    ## Keep exploring

    \`bike_health\` ranks bikes by distance ridden and repairs logged. Browse it in
    **Database**, sort by \`repairs\`, and export the bikes due for service.
    `,
  ),
];

/** The database and the notebook that explores it. */
export const bikes = { database, cells };
