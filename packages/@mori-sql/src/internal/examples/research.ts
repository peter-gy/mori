/**
 * An open research graph as a SQLite database.
 *
 * Papers from six fields over 28 years, with their authors, institutions, venues,
 * keywords, and citations. Output grows every year, topics rise and fade, and
 * citations favour recent, already well-cited work in the citing paper's own field.
 *
 * @module
 */
import * as Notebook from "./notebook.ts";
import { person } from "./names.ts";
import { Random } from "./random.ts";
import type { Database, Value } from "./load.ts";

const firstYear = 1998;
const lastYear = 2025;

interface Field {
  readonly name: string;
  readonly methods: ReadonlyArray<string>;
  readonly problems: ReadonlyArray<string>;
  /** Keywords with the year they appear and how fast they catch on. */
  readonly keywords: ReadonlyArray<readonly [string, number, number]>;
  readonly venues: ReadonlyArray<readonly [string, "journal" | "conference"]>;
}

const fields: ReadonlyArray<Field> = [
  {
    name: "Machine Learning",
    methods: [
      "Contrastive Pretraining",
      "Sparse Attention",
      "Bayesian Optimization",
      "Graph Neural Networks",
      "Diffusion Models",
      "Kernel Methods",
      "Mixture of Experts",
      "Federated Averaging",
    ],
    problems: [
      "Few-Shot Classification",
      "Out-of-Distribution Detection",
      "Long-Context Reasoning",
      "Tabular Prediction",
      "Causal Discovery",
      "Robust Generalization",
    ],
    keywords: [
      ["kernel methods", 1998, 0.2],
      ["boosting", 1998, 0.4],
      ["deep learning", 2010, 1.4],
      ["transformers", 2017, 2.2],
      ["large language models", 2020, 3],
      ["diffusion models", 2020, 2],
      ["federated learning", 2016, 1.2],
      ["interpretability", 2014, 1.1],
      ["reinforcement learning", 2005, 0.9],
    ],
    venues: [
      ["Journal of Learning Systems", "journal"],
      ["Conference on Neural Computation", "conference"],
      ["Statistical Learning Letters", "journal"],
      ["Symposium on Representation Learning", "conference"],
    ],
  },
  {
    name: "Visualization",
    methods: [
      "Linked Views",
      "Progressive Rendering",
      "Grammar-Based Specification",
      "Uncertainty Encoding",
      "Visual Embeddings",
      "Narrative Sequencing",
    ],
    problems: [
      "Exploratory Analysis",
      "Dashboard Design",
      "Large Graph Layout",
      "Model Inspection",
      "Scientific Ensembles",
      "Notebook Workflows",
    ],
    keywords: [
      ["treemaps", 1998, 0.2],
      ["parallel coordinates", 1998, 0.3],
      ["visual analytics", 2005, 1.2],
      ["storytelling", 2012, 1],
      ["uncertainty", 2008, 0.8],
      ["provenance", 2010, 0.7],
      ["computational notebooks", 2017, 1.8],
      ["visualization for ML", 2016, 1.6],
    ],
    venues: [
      ["Transactions on Visual Computing", "journal"],
      ["Visualization Conference", "conference"],
      ["EuroVis Workshop on Visual Analytics", "conference"],
      ["Information Design Journal", "journal"],
    ],
  },
  {
    name: "Human-Computer Interaction",
    methods: [
      "Mixed-Methods Study",
      "Field Deployment",
      "Wizard-of-Oz Prototype",
      "Diary Study",
      "Participatory Design",
      "Eye Tracking",
    ],
    problems: [
      "Trust in Automation",
      "Accessible Interfaces",
      "Collaborative Writing",
      "Programming Assistants",
      "Mobile Notifications",
      "Older Adults Online",
    ],
    keywords: [
      ["usability", 1998, 0.3],
      ["ubiquitous computing", 2000, 0.6],
      ["accessibility", 2004, 0.9],
      ["social computing", 2008, 1.1],
      ["human-AI interaction", 2018, 2.4],
      ["mixed reality", 2014, 1.2],
      ["end-user programming", 2002, 0.6],
    ],
    venues: [
      ["Conference on Human Factors", "conference"],
      ["Interaction Journal", "journal"],
      ["Symposium on User Interfaces", "conference"],
      ["Journal of Collaborative Work", "journal"],
    ],
  },
  {
    name: "Databases",
    methods: [
      "Vectorized Execution",
      "Learned Indexes",
      "Adaptive Query Processing",
      "Columnar Compression",
      "Incremental View Maintenance",
      "Deterministic Concurrency",
    ],
    problems: [
      "Analytical Workloads",
      "Streaming Joins",
      "Data Cleaning",
      "Approximate Queries",
      "Serverless Storage",
      "Data Lakes",
    ],
    keywords: [
      ["query optimization", 1998, 0.4],
      ["XML databases", 1999, 0.8],
      ["column stores", 2006, 1.1],
      ["stream processing", 2003, 0.9],
      ["learned systems", 2018, 1.9],
      ["data lakes", 2014, 1.2],
      ["embedded analytics", 2019, 1.5],
    ],
    venues: [
      ["Transactions on Data Systems", "journal"],
      ["Conference on Very Large Data", "conference"],
      ["Data Engineering Symposium", "conference"],
      ["Journal of Data Management", "journal"],
    ],
  },
  {
    name: "Computational Biology",
    methods: [
      "Hidden Markov Models",
      "Protein Language Models",
      "Single-Cell Clustering",
      "Phylogenetic Inference",
      "Molecular Dynamics",
      "Variant Calling",
    ],
    problems: [
      "Gene Regulation",
      "Protein Structure",
      "Microbiome Diversity",
      "Drug Response",
      "Tumour Evolution",
      "Epidemic Genomics",
    ],
    keywords: [
      ["sequence alignment", 1998, 0.4],
      ["microarrays", 2000, 0.9],
      ["next-generation sequencing", 2008, 1.3],
      ["single-cell", 2014, 1.8],
      ["protein structure prediction", 2018, 2],
      ["metagenomics", 2010, 1.1],
    ],
    venues: [
      ["Journal of Computational Biology", "journal"],
      ["Bioinformatics Conference", "conference"],
      ["Genome Methods", "journal"],
      ["Systems Biology Workshop", "conference"],
    ],
  },
  {
    name: "Climate Science",
    methods: [
      "Ensemble Downscaling",
      "Earth System Emulators",
      "Satellite Retrieval",
      "Data Assimilation",
      "Extreme Value Analysis",
      "Carbon Accounting",
    ],
    problems: [
      "Regional Heat Extremes",
      "Sea-Level Projection",
      "Methane Emissions",
      "Drought Risk",
      "Land-Use Change",
      "Aerosol Forcing",
    ],
    keywords: [
      ["climate modelling", 1998, 0.5],
      ["remote sensing", 2000, 0.8],
      ["carbon budgets", 2010, 1.3],
      ["attribution", 2012, 1.4],
      ["climate emulators", 2018, 1.9],
      ["adaptation", 2008, 1],
    ],
    venues: [
      ["Journal of Climate Dynamics", "journal"],
      ["Earth System Letters", "journal"],
      ["Climate Informatics Workshop", "conference"],
      ["Geoscience Data Journal", "journal"],
    ],
  },
];

const institutions = [
  ["University of Lindholm", "SE"],
  ["Delft Institute of Technology", "NL"],
  ["Universidad de Valcarce", "ES"],
  ["Technische Hochschule Rheinau", "DE"],
  ["ETH Zurich", "CH"],
  ["University of Edinburgh", "GB"],
  ["Université Paris Cité", "FR"],
  ["Politecnico di Torino", "IT"],
  ["University of Tartu", "EE"],
  ["Budapest University of Technology", "HU"],
  ["University of Washington", "US"],
  ["Carnegie Mellon University", "US"],
  ["University of Toronto", "CA"],
  ["University of São Paulo", "BR"],
  ["Tsinghua University", "CN"],
  ["Seoul National University", "KR"],
  ["University of Tokyo", "JP"],
  ["Indian Institute of Science", "IN"],
  ["University of Cape Town", "ZA"],
  ["University of Melbourne", "AU"],
  ["Max Planck Institute for Informatics", "DE"],
  ["Inria", "FR"],
  ["Allen Institute", "US"],
  ["Northbridge Research Lab", "US"],
  ["Aalto University", "FI"],
  ["KTH Royal Institute of Technology", "SE"],
  ["University of Vienna", "AT"],
  ["Charles University", "CZ"],
  ["University of Warsaw", "PL"],
  ["National University of Singapore", "SG"],
] as const;

const templates = [
  (method: string, problem: string) => method + " for " + problem,
  (method: string, problem: string) => "Rethinking " + problem + " with " + method,
  (method: string, problem: string) => problem + ": A " + method + " Approach",
  (method: string, problem: string) => "Scaling " + method + " to " + problem,
  (method: string, problem: string) => "When Does " + method + " Help " + problem + "?",
  (method: string, problem: string) =>
    "An Empirical Study of " + method + " in " + problem,
];

/** Fields whose work a field borrows most from. */
const neighbours = new Map([
  ["Machine Learning", ["Visualization", "Computational Biology", "Databases"]],
  ["Visualization", ["Human-Computer Interaction", "Machine Learning", "Databases"]],
  ["Human-Computer Interaction", ["Visualization", "Machine Learning"]],
  ["Databases", ["Machine Learning", "Visualization"]],
  ["Computational Biology", ["Machine Learning", "Databases"]],
  ["Climate Science", ["Machine Learning", "Databases", "Visualization"]],
]);

const papersIn = (year: number) => Math.round(110 * 1.085 ** (year - firstYear));

/** Generates every table of the research graph. */
function database(): Database {
  const random = new Random(19_980_101);

  const authors = Array.from({ length: 3200 }, (_, index) => {
    const field = random.pick(fields);
    const started = random.int(firstYear - 8, lastYear - 2);

    return {
      id: index + 1,
      name: person(random),
      field,
      institution: random.int(1, institutions.length),
      started,
      ended: Math.min(lastYear, started + Math.round(random.uniform(4, 40))),
      productivity: Math.min(5, random.lognormal(1, 0.75)),
    };
  });

  const venues = fields.flatMap((field, f) =>
    field.venues.map(([name, kind], v) => ({
      id: f * 10 + v + 1,
      name,
      kind,
      field,
      prestige: 1 / (v + 1),
    })),
  );

  interface Paper {
    readonly id: number;
    readonly field: Field;
    readonly year: number;
    readonly row: Array<Value>;
    cited: number;
  }

  const papers: Array<Paper> = [];
  const byFieldYear = new Map<string, Array<Paper>>();
  const paperRows: Array<Array<Value>> = [];
  const authorshipRows: Array<Array<Value>> = [];
  const keywordRows: Array<Array<Value>> = [];
  const citationRows: Array<Array<Value>> = [];
  const keywords = fields.flatMap((field) =>
    field.keywords.map(([term]) => ({ term, field: field.name })),
  );
  const keywordIds = new Map(keywords.map(({ term }, index) => [term, index + 1]));

  for (let year = firstYear; year <= lastYear; year++) {
    const active = authors.filter(
      (author) => author.started <= year && author.ended >= year,
    );
    const leads = new Map(
      fields.map((field) => [
        field,
        random.sampler(
          active
            .filter((author) => author.field === field)
            .map((author) => [author, author.productivity] as const),
        ),
      ]),
    );
    const everyone = random.sampler(
      active.map((author) => [author, author.productivity] as const),
    );
    const fieldWeight = (field: Field) =>
      1 +
      field.keywords.reduce(
        (sum, [, born, growth]) => sum + (year >= born ? growth * 0.15 : 0),
        0,
      );
    const pickField = random.sampler(
      fields.map((field) => [field, fieldWeight(field)] as const),
    );
    const count = papersIn(year);

    for (let n = 0; n < count; n++) {
      const field = pickField();
      const id = papers.length + 1;
      const lead = leads.get(field)?.();
      if (lead === undefined) {
        continue;
      }
      const team = new Set([lead]);
      const size = 1 + random.poisson(year < 2010 ? 1.8 : 2.8);

      while (team.size < size) {
        const coauthor = everyone();
        if (coauthor.field === field || random.chance(0.15)) {
          team.add(coauthor);
        }
      }

      const venue = random.chance(0.9)
        ? random.weighted(
            venues.flatMap((v) =>
              v.field === field ? [[v, 1 + v.prestige] as const] : [],
            ),
          )
        : random.pick(venues);
      const title = random.pick(templates)(
        random.pick(field.methods),
        random.pick(field.problems),
      );
      const openAccess = random.chance(
        0.15 + 0.6 * ((year - firstYear) / (lastYear - firstYear)),
      );
      const pages = venue.kind === "journal" ? random.int(12, 34) : random.int(8, 14);

      const row: Array<Value> = [
        id,
        title,
        year,
        venue.id,
        field.name,
        openAccess,
        pages,
        "10.5555/rg." + year + "." + String(id).padStart(5, "0"),
      ];
      paperRows.push(row);
      [...team].forEach((author, position) =>
        authorshipRows.push([id, author.id, position + 1]),
      );

      const available = field.keywords.filter(([, born]) => born <= year);
      const chosen = new Set<string>();
      const topicCount = 1 + random.poisson(1.3);
      for (let k = 0; k < topicCount && chosen.size < available.length; k++) {
        chosen.add(
          random.weighted(
            available.map(
              ([keyword, born, growth]) =>
                [
                  keyword,
                  Math.max(
                    0.05,
                    Math.min(
                      6,
                      (1 + growth * (year - born) * 0.12) *
                        (growth < 0.5 && year > 2012 ? 0.4 : 1),
                    ),
                  ),
                ] as const,
            ),
          ),
        );
      }
      for (const keyword of chosen) {
        const keywordId = keywordIds.get(keyword);
        if (keywordId !== undefined) {
          keywordRows.push([id, keywordId]);
        }
      }

      const paper = { id, field, year, cited: 0, row };
      const references =
        year === firstYear ? 0 : random.poisson(4 + (year - firstYear) * 0.22);
      const cited = new Set<number>();

      for (let r = 0; r < references; r++) {
        const sourceField = random.chance(0.82)
          ? field
          : random.chance(0.7)
            ? (fields.find(
                ({ name }) => name === random.pick(neighbours.get(field.name) ?? []),
              ) ?? field)
            : random.pick(fields);
        const age =
          Math.floor(random.exponential(year > 2015 ? 4 : 6)) +
          (random.chance(0.85) ? 1 : 0);
        if (age > year - firstYear) {
          continue;
        }
        const pool = byFieldYear.get(sourceField.name + ":" + (year - age));
        if (!pool?.length) {
          continue;
        }
        const target = random.weighted(
          pool.map((candidate) => [candidate, 1 + candidate.cited ** 1.1] as const),
        );
        if (cited.has(target.id)) {
          continue;
        }
        cited.add(target.id);
        target.cited++;
        citationRows.push([id, target.id]);
      }

      row.push(cited.size);
      papers.push(paper);
      const key = field.name + ":" + year;
      const bucket = byFieldYear.get(key) ?? [];
      bucket.push(paper);
      byFieldYear.set(key, bucket);
    }
  }

  // Like the cited-by counts open graphs publish, each paper carries its citation count.
  for (const paper of papers) {
    paper.row.splice(8, 0, paper.cited);
  }

  return {
    schema: `
CREATE TABLE institutions(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, country TEXT NOT NULL);
CREATE TABLE authors(id INTEGER PRIMARY KEY, name TEXT NOT NULL, institution_id INTEGER NOT NULL REFERENCES institutions(id), field TEXT NOT NULL, first_year INTEGER NOT NULL);
CREATE TABLE venues(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('journal', 'conference')), field TEXT NOT NULL);
CREATE TABLE papers(id INTEGER PRIMARY KEY, title TEXT NOT NULL, year INTEGER NOT NULL, venue_id INTEGER NOT NULL REFERENCES venues(id), field TEXT NOT NULL, open_access INTEGER NOT NULL, pages INTEGER NOT NULL, doi TEXT NOT NULL UNIQUE, cited_by_count INTEGER NOT NULL, reference_count INTEGER NOT NULL);
CREATE TABLE authorships(paper_id INTEGER NOT NULL REFERENCES papers(id), author_id INTEGER NOT NULL REFERENCES authors(id), position INTEGER NOT NULL, PRIMARY KEY(paper_id, author_id));
CREATE TABLE keywords(id INTEGER PRIMARY KEY, term TEXT NOT NULL UNIQUE, field TEXT NOT NULL);
CREATE TABLE paper_keywords(paper_id INTEGER NOT NULL REFERENCES papers(id), keyword_id INTEGER NOT NULL REFERENCES keywords(id), PRIMARY KEY(paper_id, keyword_id));
CREATE TABLE citations(citing_id INTEGER NOT NULL REFERENCES papers(id), cited_id INTEGER NOT NULL REFERENCES papers(id), PRIMARY KEY(citing_id, cited_id));
CREATE INDEX citations_by_cited ON citations(cited_id);
CREATE INDEX authorships_by_author ON authorships(author_id);
CREATE INDEX papers_by_venue ON papers(venue_id);
CREATE INDEX paper_keywords_by_keyword ON paper_keywords(keyword_id);
`,
    tables: [
      {
        name: "institutions",
        rows: institutions.map(([name, country], index) => [index + 1, name, country]),
      },
      {
        name: "authors",
        rows: authors.map((author) => [
          author.id,
          author.name,
          author.institution,
          author.field.name,
          Math.max(firstYear, author.started),
        ]),
      },
      {
        name: "venues",
        rows: venues.map((venue) => [
          venue.id,
          venue.name,
          venue.kind,
          venue.field.name,
        ]),
      },
      { name: "papers", rows: paperRows },
      { name: "authorships", rows: authorshipRows },
      {
        name: "keywords",
        rows: keywords.map(({ term, field }, index) => [index + 1, term, field]),
      },
      { name: "paper_keywords", rows: keywordRows },
      { name: "citations", rows: citationRows },
    ],
    views: `
CREATE VIEW paper_metrics AS
SELECT p.id, p.title, p.year, p.field, v.name AS venue, v.kind AS venue_kind, p.open_access,
  a.authors, p.cited_by_count AS citations, p.reference_count AS refs
FROM papers p
JOIN venues v ON v.id = p.venue_id
JOIN (SELECT paper_id, count(*) AS authors FROM authorships GROUP BY paper_id) a ON a.paper_id = p.id;

CREATE VIEW author_metrics AS
WITH ranked AS (
  SELECT s.author_id, m.citations,
    row_number() OVER (PARTITION BY s.author_id ORDER BY m.citations DESC) AS rank
  FROM authorships s JOIN paper_metrics m ON m.id = s.paper_id
)
SELECT a.id, a.name, i.name AS institution, i.country, a.field,
  count(*) AS papers,
  sum(r.citations) AS citations,
  max(CASE WHEN r.citations >= r.rank THEN r.rank ELSE 0 END) AS h_index
FROM authors a
JOIN institutions i ON i.id = a.institution_id
JOIN ranked r ON r.author_id = a.id
GROUP BY a.id;

CREATE VIEW venue_impact AS
SELECT v.name, v.kind, v.field, count(m.id) AS papers,
  round(avg(m.citations), 2) AS mean_citations,
  round(avg(m.open_access), 3) AS open_access_share
FROM venues v JOIN paper_metrics m ON m.venue = v.name
GROUP BY v.id;

CREATE VIEW field_flows AS
SELECT a.field AS citing_field, b.field AS cited_field, a.year AS citing_year,
  b.year AS cited_year, count(*) AS citations
FROM citations c
JOIN papers a ON a.id = c.citing_id
JOIN papers b ON b.id = c.cited_id
GROUP BY 1, 2, 3, 4;

CREATE VIEW keyword_trends AS
SELECT k.term, k.field, p.year, count(*) AS papers
FROM paper_keywords pk
JOIN keywords k ON k.id = pk.keyword_id
JOIN papers p ON p.id = pk.paper_id
GROUP BY 1, 2, 3;
`,
  };
}

/** The notebook that walks through the research graph. */
const cells: ReadonlyArray<Notebook.Cell> = [
  Notebook.md(
    "intro",
    `
    # An open research graph

    Twenty-eight years of papers from six fields, from 1998 to 2025: about 12,000
    papers by 3,200 authors at 30 institutions, published in 24 venues, tagged with
    keywords, and joined by their citations. The views \`paper_metrics\`,
    \`author_metrics\`, \`venue_impact\`, \`field_flows\`, and \`keyword_trends\` count
    what the tables connect.

    Pick a field and a window under **Inputs**, and the queries below follow.
    `,
  ),
  Notebook.parameter("field", "Machine Learning"),
  Notebook.parameter("since_year", 2018, "first year of the recent window"),
  Notebook.md(
    "topics-note",
    `
    ## Rising and fading topics

    Each keyword's share of the field's papers in the recent window, against its
    share before. A ratio above 1 means the topic is growing.
    `,
  ),
  Notebook.query(
    "topics",
    `
    WITH counts AS (
      SELECT term,
        sum(papers) FILTER (WHERE year >= {since_year}) AS recent,
        sum(papers) FILTER (WHERE year < {since_year}) AS earlier
      FROM keyword_trends WHERE field = {field}
      GROUP BY term
    ), totals AS (
      SELECT count(*) FILTER (WHERE year >= {since_year}) AS recent,
        count(*) FILTER (WHERE year < {since_year}) AS earlier
      FROM papers WHERE field = {field}
    )
    SELECT term,
      coalesce(c.recent, 0) AS recent_papers,
      round(1.0 * coalesce(c.recent, 0) / t.recent, 3) AS recent_share,
      round(1.0 * coalesce(c.earlier, 0) / t.earlier, 3) AS earlier_share,
      round((1.0 * coalesce(c.recent, 0) / t.recent) / nullif(1.0 * coalesce(c.earlier, 0) / t.earlier, 0), 2) AS growth
    FROM counts c, totals t
    ORDER BY growth DESC NULLS FIRST
    `,
  ),
  Notebook.md(
    "authors-note",
    `
    ## Who shapes the field

    Authors whose home field is \`field\`, ranked by h-index: the largest h such that
    h of their papers have at least h citations each.
    `,
  ),
  Notebook.parameter("min_papers", 5, "papers an author needs to be listed"),
  Notebook.query(
    "leaders",
    `
    SELECT name, institution, country, papers, citations, h_index
    FROM author_metrics
    WHERE field = {field} AND papers >= {min_papers}
    ORDER BY h_index DESC, citations DESC
    `,
  ),
  Notebook.md(
    "papers-note",
    `
    ## The field's papers

    Every paper of \`field\` since \`since_year\`, with its first author and venue.
    Sort by \`citations\`, read the histogram of \`year\` in its header, switch
    \`open_access_only\` on, or select a bar under \`venue_kind\` and choose
    **Selection SQL** to keep the filter as a query.
    `,
  ),
  Notebook.parameter("open_access_only", false),
  Notebook.query(
    "field_papers",
    `
    SELECT p.id, p.title, p.year, v.name AS venue, v.kind AS venue_kind,
      a.name AS first_author, i.name AS institution,
      p.cited_by_count AS citations, p.reference_count AS refs, p.open_access
    FROM papers p
    JOIN venues v ON v.id = p.venue_id
    JOIN authorships s ON s.paper_id = p.id AND s.position = 1
    JOIN authors a ON a.id = s.author_id
    JOIN institutions i ON i.id = a.institution_id
    WHERE p.field = {field} AND p.year >= {since_year}
      AND (p.open_access = 1 OR NOT {open_access_only})
    ORDER BY p.cited_by_count DESC
    `,
  ),
  Notebook.md(
    "flows-note",
    `
    ## Who cites whom

    Citations made since \`since_year\`, from each citing field to each cited field.
    Most citations stay at home. The share shows how much each field borrows.
    `,
  ),
  Notebook.query(
    "flows",
    `
    SELECT citing_field, cited_field, sum(citations) AS citations,
      round(1.0 * sum(citations) / sum(sum(citations)) OVER (PARTITION BY citing_field), 3) AS share
    FROM field_flows
    WHERE citing_year >= {since_year}
    GROUP BY 1, 2
    ORDER BY citing_field, citations DESC
    `,
  ),
  Notebook.md(
    "age-note",
    `
    ## How old is the work people cite?

    The median age of references, by the year of the citing paper, in \`field\`.
    Fast-moving fields cite younger work.
    `,
  ),
  Notebook.query(
    "reference_age",
    `
    WITH ages AS (
      SELECT citing_year, citing_year - cited_year AS age, citations,
        sum(citations) OVER (PARTITION BY citing_year ORDER BY citing_year - cited_year) AS running,
        sum(citations) OVER (PARTITION BY citing_year) AS total
      FROM field_flows
      WHERE citing_field = {field}
    )
    SELECT citing_year, min(age) FILTER (WHERE running >= total / 2.0) AS median_age, max(total) AS references_made
    FROM ages
    GROUP BY citing_year
    ORDER BY citing_year
    `,
  ),
  Notebook.md(
    "explore",
    `
    ## Keep exploring

    \`venue_impact\` compares the 24 venues. Open it in **Database**, choose
    **Preview rows**, and **Insert query** to keep a query in this document.
    `,
  ),
];

/** The database and the notebook that explores it. */
export const research = { database, cells };
