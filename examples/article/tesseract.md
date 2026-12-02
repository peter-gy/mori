# Rotating a tesseract

A tesseract has sixteen corners. Each corner has four coordinates, each either −1 or +1. An edge joins two corners that differ in exactly one coordinate. The colors in this drawing identify the coordinate that changes along each edge.

Drag the shape sideways to rotate in the **x–w plane** or vertically to rotate in the **y–w plane**. The matrix records both turns. You can also change a matrix entry directly. Try setting the first row to all zeros to flatten the x dimension.

<tesseract-figure id="tesseract"></tesseract-figure>

## Where did the fourth coordinate go?

Each column tells you where the corresponding basis vector lands. The top-right entry says how much of the original w coordinate lands on x. At zero rotation the edges along w project to points. After a quarter turn they run along x.

Orbit the camera by <t-num name="camera" min="-180" max="180" step="1" label="Camera azimuth">25</t-num> degrees. The picture changes, but every matrix entry stays where it was. Orbiting changes how you see the projection. Rotating the tesseract changes the projection itself.
