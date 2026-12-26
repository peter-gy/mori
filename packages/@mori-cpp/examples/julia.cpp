// @cell intro
md(R"(# A Julia set, drawn while you drag

Every pixel repeats `z = z * z + c` until it escapes, up to 160 times. The function that counts the steps stands below the picture, since the cells of a program may come in any order.)");

// @cell c {"hide_code":true}
auto real = slider("Real part", -1, 1, -0.7, 0.01);
auto imaginary = slider("Imaginary part", -1, 1, 0.27, 0.01);

// @cell picture
constexpr int width = 720, height = 480;
auto began = chrono::steady_clock::now();
vector<unsigned> top;
image(width, height, [&](int x, int y) {
  // Turned by half a circle the picture is the same, so its upper half is enough.
  if (y >= height / 2) {
    unsigned color = top.back();
    top.pop_back();
    return color;
  }
  double n = steps_at((x - width / 2 + 0.5) / 200, (y - height / 2 + 0.5) / 200);
  top.push_back(shade(sqrt(n / 130)));
  return top.back();
});
auto took = chrono::duration<double, milli>(chrono::steady_clock::now() - began).count();
stat(group(width * height) + " pixels in", format("{:.0f} ms", took));

// @cell steps
auto steps_at(double x, double y) {
  double old_x = x, old_y = y;
  int n = 0;
  for (; x * x + y * y < 16; n++) {
    double next = x * x - y * y + real;
    y = 2 * x * y + imaginary;
    x = next;
    // A point that comes back to where it was goes around forever.
    if (n == 160 || abs(x - old_x) + abs(y - old_y) < 0.001) return 0.0;
    if ((n & (n - 1)) == 0) old_x = x, old_y = y;
  }
  // The distance beyond the edge turns bands into a smooth scale.
  return n + 1 - log2(log2(x * x + y * y) / 2);
}
