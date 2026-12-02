/** WebMCP tools for the reader’s current projection. @module */

/** Registers browser-local inspection and rotation until the figure unmounts. */
export function registerTools(scope, rotate, signal) {
  if (!document.modelContext?.registerTool) {
    return;
  }
  const inspect = () => ({
    matrix: structuredClone(scope.peek("transform")),
    cameraDegrees: scope.peek("camera") ?? 25,
  });
  const tools = [
    {
      name: "inspect_tesseract",
      description: "Read the displayed transformation matrix and camera azimuth.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: inspect,
    },
    {
      name: "rotate_tesseract",
      description: "Rotate this reader’s tesseract in the x–w or y–w plane.",
      inputSchema: {
        type: "object",
        properties: {
          plane: { enum: ["xw", "yw"] },
          degrees: { type: "number", minimum: -360, maximum: 360 },
        },
        required: ["plane", "degrees"],
        additionalProperties: false,
      },
      execute: ({ plane, degrees }) => {
        if (
          !["xw", "yw"].includes(plane) ||
          !Number.isFinite(degrees) ||
          Math.abs(degrees) > 360
        ) {
          throw new Error(
            "Choose plane xw or yw and a finite angle between −360 and 360 degrees.",
          );
        }
        rotate(plane, (degrees * Math.PI) / 180);
        return inspect();
      },
    },
  ];
  for (const tool of tools) {
    document.modelContext.registerTool(tool, { signal }).catch((error) => {
      if (!signal.aborted) {
        globalThis.reportError(error);
      }
    });
  }
}
