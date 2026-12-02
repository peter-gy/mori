# An interactive Markdown article

[Rotating a tesseract](tesseract.md) is a Markdown article with an editable transformation matrix and a browser-rendered projection. Build its standalone HTML file at the repository root after `bun setup`.

```sh
bun run --cwd examples/article build tesseract.md /tmp/tesseract.html
```

Open `/tmp/tesseract.html`. Drag the tesseract and watch the numbers in the transformation matrix change. Edit a matrix entry to redraw the projection. Orbiting the camera changes the view and preserves the matrix. With the drawing focused, the arrow keys rotate the object.

The Markdown contains prose and ordinary custom elements. [vangle](https://koaning.github.io/vangle/docs/javascript.html), a library for reactive HTML, holds the transformation and camera azimuth in the article's browser scope. The publisher includes its JavaScript and styles inside the HTML. The example runs offline and can be served as a static file. Publish trusted Markdown because the publisher preserves authored HTML and browser code.

## Reader tools

Browsers that expose the [WebMCP API](https://developer.chrome.com/docs/ai/webmcp) can inspect or rotate the published tesseract. `inspect_tesseract` returns its transformation matrix and camera angle. `rotate_tesseract` accepts a plane (`xw` or `yw`) and an angle in degrees between −360 and 360, and returns the updated state. Both operate on the displayed figure in the reader's tab.
