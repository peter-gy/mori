// @cell intro
md(R"(# Saving a little every month

Move a slider, or drag a result to the number you want and the slider follows. Every cell below is compiled C++, and none of them compiles again for it.)");

// @cell monthly
auto monthly = slider("Each month", 0, 2000);
auto rate = slider("Yearly return in percent", 0, 12, 6, 0.5);

// @cell savings
double pot = 0;
vector<double> years;
vector<double> paid;
for (int m = 1; m <= 360; m++) {
  pot = pot * (1 + rate / 1200) + monthly;
  if (m % 12 == 0) {
    years.push_back(pot);
    paid.push_back(m * monthly);
  }
}
stat("After 30 years", "$" + group(pot));
stat("Paid in", "$" + group(paid.back()));
plot(years, "Savings").add(paid, "Paid in").xlabel("years");

// @cell milestones
struct Milestone { double target; optional<int> years; };
vector<Milestone> milestones;
for (double target : {100'000, 250'000, 500'000, 1'000'000}) {
  auto reached = ranges::lower_bound(years, target);
  milestones.push_back({target, reached == years.end() ? nullopt : optional<int>(reached - years.begin() + 1)});
}
milestones
