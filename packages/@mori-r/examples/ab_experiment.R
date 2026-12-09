# @app {"title":"Bayesian A/B test","width":"medium"}

# @cell intro
mori$md(
  "# A Bayesian A/B test of a checkout page",
  "",
  "A shop sends half its visitors to a new checkout page. Both pages start from the",
  "same Beta prior centred on an 8% conversion rate, and each page's conversions",
  "update it to a Beta posterior. Draws from the two posteriors answer how likely",
  "the new page converts better, and by how much.",
  "",
  "Under **Inputs**, drag `visitors` for a larger test, `true_lift` for the lift",
  "the new page really has, and `prior_strength` for a more sceptical prior."
)

# @cell setup
library(dplyr, warn.conflicts = FALSE)
library(ggplot2)

# @cell visitors
# Visitors per page.
visitors <- mori$live(2400, min = 400, max = 10000, step = 200)

# @cell true_lift
# The relative lift the new page's conversions follow.
true_lift <- mori$live(0.12, min = -0.1, max = 0.35, step = 0.01)

# @cell prior_strength
# How many visitors' worth of evidence the prior is worth.
prior_strength <- mori$live(50, min = 10, max = 400, step = 10)

# @cell posteriors
.base_rate <- 0.08

posteriors <- tibble(
  page = c("current", "new"),
  visitors = visitors,
  conversions = round(visitors * .base_rate * c(1, 1 + true_lift))
) |>
  mutate(
    alpha = 1 + prior_strength * .base_rate + conversions,
    beta = 1 + prior_strength * (1 - .base_rate) + visitors - conversions,
    mean_rate = alpha / (alpha + beta)
  )

posteriors

# @cell draws
set.seed(42)

draws <- posteriors |>
  reframe(rate = rbeta(8000, alpha, beta), .by = page) |>
  mutate(draw = row_number(), .by = page) |>
  tidyr::pivot_wider(names_from = page, values_from = rate) |>
  mutate(lift = new / current - 1)

# @cell verdict
.interval <- quantile(draws$lift, c(0.025, 0.975))

mori$md(sprintf(
  paste(
    "The new page converts better with probability **%.1f%%**.",
    "Its expected lift is **%+.1f%%**, and with 95%% probability the lift lies",
    "between %+.1f%% and %+.1f%%."
  ),
  100 * mean(draws$lift > 0),
  100 * mean(draws$lift),
  100 * .interval[[1]],
  100 * .interval[[2]]
))

# @cell posterior_plot
draws |>
  tidyr::pivot_longer(c(current, new), names_to = "page", values_to = "rate") |>
  ggplot(aes(rate, colour = page, fill = page)) +
  geom_density(alpha = 0.2, linewidth = 0.8) +
  geom_vline(
    aes(xintercept = mean_rate, colour = page),
    data = posteriors,
    linetype = "dashed",
    show.legend = FALSE
  ) +
  scale_x_continuous(labels = scales::label_percent(accuracy = 0.1)) +
  scale_y_continuous(expand = expansion(mult = c(0, 0.05))) +
  scale_colour_mori() +
  scale_fill_mori() +
  labs(
    title = "Where each page's conversion rate could lie",
    subtitle = sprintf(
      "Posterior densities from %s visitors per page, dashed at each mean",
      scales::comma(visitors)
    ),
    x = "Conversion rate",
    y = NULL,
    colour = "Page",
    fill = "Page",
    alt = sprintf(
      paste(
        "Density plot of the posterior conversion rate of the current and the new",
        "checkout page, with dashed lines at the posterior means of %.2f%% and %.2f%%."
      ),
      100 * posteriors$mean_rate[[1]],
      100 * posteriors$mean_rate[[2]]
    )
  ) +
  theme_mori() +
  theme(axis.text.y = element_blank())

# @cell lift_plot
draws |>
  mutate(direction = if_else(lift > 0, "new page better", "current page better")) |>
  ggplot(aes(lift, fill = direction)) +
  geom_histogram(bins = 60, boundary = 0) +
  geom_vline(xintercept = 0, colour = mori$theme$axis) +
  scale_x_continuous(labels = scales::label_percent()) +
  scale_y_continuous(expand = expansion(mult = c(0, 0.05))) +
  scale_fill_mori(limits = c("new page better", "current page better")) +
  labs(
    title = "How much better the new page converts",
    subtitle = "8,000 draws of the relative lift, split at no difference",
    x = "Relative lift of the new page",
    y = "Draws",
    fill = NULL,
    alt = sprintf(
      paste(
        "Histogram of 8,000 posterior draws of the new page's relative lift, split",
        "at zero. %.1f%% of the draws fall above zero."
      ),
      100 * mean(draws$lift > 0)
    )
  ) +
  theme_mori()
