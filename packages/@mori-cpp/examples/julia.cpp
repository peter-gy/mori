// @cell intro
md(R"(# A Julia set, drawn while you drag

Every pixel repeats `z = z * z + c` until it escapes, up to 400 times. The function that counts the steps stands below the picture, since the cells of a program may come in any order.)");

// @cell c {"hide_code":true}
auto real = slider("Real part", -1, 1, -0.7, 0.01);
auto imaginary = slider("Imaginary part", -1, 1, 0.27, 0.01);

// @cell picture
long steps = 0;
auto began = chrono::steady_clock::now();
image(720, 480, [&](int x, int y) {
  double n = steps_at((x - 360) / 200.0, (y - 240) / 200.0);
  steps += n > 0 ? n : 400;
  return shade(n > 0 ? pow(n / 120, 0.45) : 0);
});
auto took = chrono::duration<double, milli>(chrono::steady_clock::now() - began).count();
stat("Steps", group(steps / 1e6, 1) + " million");
stat("Time", format("{:.0f} ms", took));

// @cell steps
auto steps_at(double x, double y) {
  int n = 0;
  for (; n < 400 && x * x + y * y < 16; n++) {
    double next = x * x - y * y + real;
    y = 2 * x * y + imaginary;
    x = next;
  }
  // The distance beyond the edge turns bands into a smooth scale.
  return n == 400 ? 0.0 : n + 1 - log2(log2(x * x + y * y) / 2);
}
