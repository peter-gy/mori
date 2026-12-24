/** Renders Markdown cells into HTML for notebook output. @module */
export const escapeHtml = (text: string) =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

function inline(text: string, depth = 0): string {
  if (depth > 12) {
    return escapeHtml(text);
  }

  // An underscore inside a word, as in `order_id`, and a mark beside a space are text.
  const spans =
    /(`+)([\s\S]*?)\1|\[([^\]\n]+)\]\(([^\s()]+)\)|\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)|(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])|(?<!\*)\*(?![\s*])([^\n]+?)(?<![\s*])\*(?!\*)|(?<![\p{L}\p{N}_])_(?=\S)([^\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu;

  let html = "",
    end = 0;

  for (const match of text.matchAll(spans)) {
    html += escapeHtml(text.slice(end, match.index));
    end = match.index + match[0].length;

    if (match[1]) {
      const code = match[2].replaceAll("\n", " ");
      html +=
        "<code>" +
        escapeHtml(/^ .+ $/.test(code) && code.trim() ? code.slice(1, -1) : code) +
        "</code>";
    } else if (match[3]) {
      const label = inline(match[3], depth + 1);
      let allowed = false;

      try {
        allowed = ["http:", "https:", "mailto:"].includes(
          new URL(match[4], "https://localhost/").protocol,
        );
      } catch {
        /* Malformed destinations render as plain text. */
      }

      html += allowed
        ? '<a href="' + escapeHtml(match[4]) + '">' + label + "</a>"
        : label;
    } else {
      const strong = match[5] ?? match[6];
      const tag = strong === undefined ? "em" : "strong";
      const marked = strong ?? match[7] ?? match[8] ?? "";
      html += "<" + tag + ">" + inline(marked, depth + 1) + "</" + tag + ">";
    }
  }

  return html + escapeHtml(text.slice(end));
}

const fence = /^ {0,3}(`{3,}|~{3,})/;
const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
const item = /^\s*([-+*]|\d+\.)\s+(.+)$/;
const delimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const fields = (line: string) =>
  line
    .trim()
    .replaceAll(/^\||\|$/g, "")
    .split("|")
    .map((v) => inline(v.trim()));

export function markdown(source: string): string {
  const lines = source.replaceAll(/\r\n?/g, "\n").split("\n");
  const blocks: Array<string> = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i++];

    if (!line.trim()) {
      continue;
    }

    const open = fence.exec(line),
      title = heading.exec(line),
      first = item.exec(line);

    if (open) {
      const body: Array<string> = [];

      const close = new RegExp(
        "^ {0,3}" + open[1][0] + "{" + open[1].length + String.raw`,}\s*$`,
      );

      while (i < lines.length && !close.test(lines[i])) {
        body.push(lines[i++]);
      }
      i++;
      blocks.push("<pre><code>" + escapeHtml(body.join("\n")) + "</code></pre>");
    } else if (title) {
      const tag = "h" + title[1].length;
      blocks.push("<" + tag + ">" + inline(title[2]) + "</" + tag + ">");
    } else if (first) {
      const ordered = /^\d/.test(first[1]),
        tag = ordered ? "ol" : "ul";

      const entries = [first[2]];

      while (i < lines.length) {
        const next = item.exec(lines[i]);

        if (!next || /^\d/.test(next[1]) !== ordered) {
          break;
        }
        entries.push(next[2]);
        i++;
      }

      blocks.push(
        "<" +
          tag +
          ">" +
          entries.map((entry) => "<li>" + inline(entry) + "</li>").join("") +
          "</" +
          tag +
          ">",
      );
    } else if (line.includes("|") && delimiter.test(lines[i] ?? "")) {
      i++;
      const head = fields(line);
      const rows = [];

      while (i < lines.length && lines[i].includes("|")) {
        const values = fields(lines[i++]);
        rows.push(
          "<tr>" +
            head.map((_, col) => "<td>" + (values[col] ?? "") + "</td>").join("") +
            "</tr>",
        );
      }

      blocks.push(
        "<table><thead><tr>" +
          head.map((v) => "<th>" + v + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows.join("") +
          "</tbody></table>",
      );
    } else {
      const paragraph = [line];

      while (
        i < lines.length &&
        lines[i].trim() &&
        !heading.test(lines[i]) &&
        !item.test(lines[i]) &&
        !fence.test(lines[i]) &&
        !(lines[i].includes("|") && delimiter.test(lines[i + 1] ?? ""))
      ) {
        paragraph.push(lines[i++]);
      }
      blocks.push("<p>" + inline(paragraph.join("\n")) + "</p>");
    }
  }

  return blocks.join("\n");
}
