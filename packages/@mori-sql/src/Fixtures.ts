/** Deterministic databases for testing host clients and exploring SQL notebooks. @module */
import { DuckDBInstance } from "@duckdb/node-api";
import { DatabaseSync } from "node:sqlite";

/** Creates the ecommerce schema, sample transactions, and reporting views at path. */
export async function createEcommerceDuckDb(path: string) {
  const db = await DuckDBInstance.create(path);

  try {
    const c = await db.connect();

    try {
      await c.run(`
BEGIN;
CREATE SCHEMA raw;
CREATE SCHEMA staging;
CREATE SCHEMA analytics;
CREATE TABLE raw.customers(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, joined DATE, profile STRUCT(region VARCHAR, tier INTEGER));
CREATE TABLE raw.products(id INTEGER PRIMARY KEY, title VARCHAR NOT NULL, price DECIMAL(10,2), tags VARCHAR[]);
CREATE TABLE raw.orders(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES raw.customers(id), placed_at TIMESTAMP);
CREATE TABLE raw.line_items(id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES raw.orders(id), product_id INTEGER REFERENCES raw.products(id), quantity INTEGER);
CREATE TABLE raw.shipments(id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES raw.orders(id), delivered_at TIMESTAMP);
CREATE TABLE raw.clickstream_events(id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES raw.customers(id), occurred_at TIMESTAMP, event VARCHAR);
INSERT INTO raw.customers SELECT i, 'Customer '||i, DATE '2022-01-01' + (i%365)::INTEGER, {'region': CASE WHEN i%2=0 THEN 'EU' ELSE 'US' END, 'tier': (i%4)::INTEGER} FROM range(320) r(i);
INSERT INTO raw.products SELECT i, 'Product '||i, 5+i*0.25, ['catalog',CASE WHEN i%2=0 THEN 'home' ELSE 'outdoor' END] FROM range(100) r(i);
INSERT INTO raw.orders SELECT i,i%320,TIMESTAMP '2023-01-01' + INTERVAL '1 day' * (i%720) FROM range(1600) r(i);
INSERT INTO raw.line_items SELECT i,i%1600,i%100,1+i%4 FROM range(4800) r(i);
INSERT INTO raw.shipments SELECT id,id,placed_at + INTERVAL '1 day' * (1+id%6) FROM raw.orders;
INSERT INTO raw.clickstream_events SELECT i,i%320,TIMESTAMP '2023-01-01' + INTERVAL '1 hour'*i, CASE WHEN i%5=0 THEN 'checkout' ELSE 'browse' END FROM range(2400) r(i);
CREATE VIEW staging.enriched_orders AS
  SELECT o.id AS order_id,c.id AS customer_id,c.joined,o.placed_at,SUM(l.quantity*p.price) AS revenue
  FROM raw.orders o JOIN raw.customers c ON c.id=o.customer_id
  JOIN raw.line_items l ON l.order_id=o.id JOIN raw.products p ON p.id=l.product_id
  GROUP BY o.id,c.id,c.joined,o.placed_at;
CREATE VIEW analytics.monthly_cohort_revenue AS
  WITH monthly AS (
    SELECT customer_id,date_trunc('month',joined) AS cohort,date_trunc('month',placed_at) AS month,sum(revenue) AS revenue
    FROM staging.enriched_orders GROUP BY customer_id,cohort,month
  ) SELECT *,lag(revenue) OVER (PARTITION BY customer_id ORDER BY month) AS previous_revenue,
    sum(revenue) OVER (PARTITION BY customer_id ORDER BY month ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS rolling_revenue FROM monthly;
CREATE VIEW analytics.customer_ltv_segments AS
  SELECT customer_id,sum(revenue) AS lifetime_revenue,CASE WHEN sum(revenue)>500 THEN 'high' ELSE 'standard' END AS segment
  FROM analytics.monthly_cohort_revenue GROUP BY customer_id;
CREATE VIEW analytics.executive_kpis AS SELECT segment,count(*) AS customers,sum(lifetime_revenue) AS revenue FROM analytics.customer_ltv_segments GROUP BY segment;
CREATE VIEW analytics.fulfillment_sla AS SELECT s.segment,avg(date_diff('day',o.placed_at,h.delivered_at)) AS mean_days
  FROM analytics.customer_ltv_segments s JOIN raw.orders o ON o.customer_id=s.customer_id JOIN raw.shipments h ON h.order_id=o.id GROUP BY s.segment;
COMMIT;
`);
    } finally {
      c.closeSync();
    }
  } finally {
    db.closeSync();
  }
}

/** Creates the research graph with citation chains, reviews, and metric views. */
export async function createResearchGraphSqlite(path: string) {
  const db = new DatabaseSync(path);

  try {
    db.exec(`
BEGIN;
CREATE TABLE venues(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE authors(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE papers(id INTEGER PRIMARY KEY, venue_id INTEGER NOT NULL REFERENCES venues(id), title TEXT NOT NULL, year INTEGER);
CREATE TABLE authorships(paper_id INTEGER REFERENCES papers(id),author_id INTEGER REFERENCES authors(id),position INTEGER,PRIMARY KEY(paper_id,author_id));
CREATE TABLE citations(citing INTEGER REFERENCES papers(id),cited INTEGER REFERENCES papers(id),PRIMARY KEY(citing,cited));
CREATE TABLE reviews(id INTEGER PRIMARY KEY,paper_id INTEGER REFERENCES papers(id),reviewer INTEGER REFERENCES authors(id),score INTEGER);
CREATE INDEX citation_target ON citations(cited);
CREATE INDEX papers_by_venue ON papers(venue_id);
CREATE INDEX reviews_by_paper ON reviews(paper_id);
CREATE INDEX authorship_by_author ON authorships(author_id);
`);

    const rows = (
      n: number,
      sql: string,
      values: (i: number) => Array<string | number>,
    ) => {
      const stmt = db.prepare(sql);

      for (let i = 1; i <= n; i++) {
        stmt.run(...values(i));
      }
    };

    rows(12, "INSERT INTO venues VALUES (?,?)", (i) => [i, "Venue " + i]);
    rows(240, "INSERT INTO authors VALUES (?,?)", (i) => [i, "Author " + i]);
    rows(1000, "INSERT INTO papers VALUES (?,?,?,?)", (i) => [
      i,
      1 + (i % 12),
      "Paper " + i,
      2000 + (i % 25),
    ]);
    rows(2000, "INSERT INTO authorships VALUES (?,?,?)", (i) => [
      Math.ceil(i / 2),
      1 + (i % 240),
      1 + ((i - 1) % 2),
    ]);
    rows(999, "INSERT INTO citations VALUES (?,?)", (i) => [i + 1, i]);
    rows(975, "INSERT INTO citations VALUES (?,?)", (i) => [i + 25, i]);
    rows(2000, "INSERT INTO reviews VALUES (?,?,?,?)", (i) => [
      i,
      1 + ((i - 1) % 1000),
      1 + (i % 240),
      1 + (i % 5),
    ]);
    db.exec(`
CREATE VIEW paper_metrics AS SELECT p.id,p.venue_id,p.year,
  (SELECT count(*) FROM citations c WHERE c.cited=p.id) AS citations,
  (SELECT avg(score) FROM reviews r WHERE r.paper_id=p.id) AS review_score FROM papers p;
CREATE VIEW author_metrics AS SELECT a.id,a.name,count(m.id) AS papers,sum(m.citations) AS citations
  FROM authors a JOIN authorships s ON s.author_id=a.id JOIN paper_metrics m ON m.id=s.paper_id GROUP BY a.id;
CREATE VIEW venue_impact AS SELECT v.name,count(m.id) AS papers,avg(m.citations) AS mean_citations
  FROM venues v JOIN paper_metrics m ON m.venue_id=v.id GROUP BY v.id;
CREATE VIEW citation_pairs AS SELECT c.citing,c.cited,a.year AS citing_year,b.year AS cited_year
  FROM citations c JOIN papers a ON a.id=c.citing JOIN papers b ON b.id=c.cited;
COMMIT;`);
  } finally {
    db.close();
  }
}
