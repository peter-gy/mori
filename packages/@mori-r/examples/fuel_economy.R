# @app {"title":"Fuel economy","width":"medium"}

# @cell intro
mori$md(
  "# Fuel economy and vehicle weight",
  "",
  "In 1974, *Motor Trend* road-tested 32 cars, and R ships the results as `mtcars`.",
  "This document fits a linear model of miles per gallon on weight, cylinder count,",
  "and transmission, then draws the fit and its coefficients.",
  "",
  "Under **Inputs**, drag `max_weight` to leave out the heavier cars and `conf_level`",
  "to widen or narrow every interval."
)

# @cell setup
library(dplyr, warn.conflicts = FALSE)
library(ggplot2)

# @cell max_weight
# The heaviest car the model sees, in thousands of pounds.
max_weight <- mori$live(5.5, min = 3, max = 5.5, step = 0.25)

# @cell conf_level
conf_level <- mori$live(0.95, min = 0.8, max = 0.99, step = 0.01)

# @cell vehicles
vehicles <- mtcars |>
  tibble::rownames_to_column("model") |>
  as_tibble() |>
  transmute(
    model,
    mpg,
    weight = wt,
    horsepower = hp,
    cylinders = factor(cyl),
    transmission = if_else(am == 1, "manual", "automatic")
  ) |>
  filter(weight <= max_weight) |>
  arrange(desc(mpg))

vehicles

# @cell by_cylinders
by_cylinders <- vehicles |>
  summarise(
    cars = n(),
    mpg = round(mean(mpg), 1),
    weight = round(mean(weight), 2),
    horsepower = round(mean(horsepower)),
    manual = mean(transmission == "manual"),
    .by = cylinders
  ) |>
  arrange(cylinders)

by_cylinders

# @cell fit
fit <- lm(mpg ~ weight + cylinders + transmission, data = vehicles)

coefficients <- broom::tidy(fit, conf.int = TRUE, conf.level = conf_level) |>
  mutate(across(where(is.numeric), \(x) signif(x, 3)))

coefficients

# @cell weight_plot
.per_klb <- coefficients |>
  filter(term == "weight") |>
  pull(estimate)

vehicles |>
  ggplot(aes(weight, mpg, colour = cylinders, fill = cylinders)) +
  geom_smooth(
    method = "lm",
    formula = y ~ x,
    level = conf_level,
    alpha = 0.15,
    linewidth = 0.8
  ) +
  geom_point(size = 2.4) +
  scale_colour_mori() +
  scale_fill_mori() +
  labs(
    title = "Heavier cars travel fewer miles per gallon",
    subtitle = sprintf(
      "%d cars up to %.2f thousand lb, with %.0f%% confidence bands per cylinder count",
      nrow(vehicles),
      max_weight,
      100 * conf_level
    ),
    x = "Weight (1,000 lb)",
    y = "Miles per gallon",
    colour = "Cylinders",
    fill = "Cylinders",
    caption = "Source: Motor Trend, 1974 (datasets::mtcars)",
    alt = sprintf(
      paste(
        "Scatter plot of miles per gallon against weight for %d cars, coloured by",
        "cylinder count, with a fitted line and confidence band for each count.",
        "Holding cylinders and transmission fixed, each extra 1,000 lb costs %.1f mpg."
      ),
      nrow(vehicles),
      -.per_klb
    )
  ) +
  theme_mori()

# @cell coefficient_plot
.terms <- coefficients |>
  filter(term != "(Intercept)") |>
  mutate(
    term = recode_values(
      term,
      "weight" ~ "Weight (per 1,000 lb)",
      "cylinders6" ~ "6 cylinders (vs 4)",
      "cylinders8" ~ "8 cylinders (vs 4)",
      "transmissionmanual" ~ "Manual (vs automatic)"
    ),
    term = reorder(term, estimate)
  )

.terms |>
  ggplot(aes(estimate, term)) +
  geom_vline(xintercept = 0, colour = mori$theme$axis) +
  geom_pointrange(
    aes(xmin = conf.low, xmax = conf.high),
    colour = mori$theme$series[[1]],
    size = 0.5,
    linewidth = 0.9
  ) +
  labs(
    title = "What each term of the model adds to mileage",
    subtitle = sprintf(
      "Change in miles per gallon with %.0f%% confidence intervals",
      100 * conf_level
    ),
    x = "Change in miles per gallon",
    y = NULL,
    alt = sprintf(
      paste(
        "Dot-and-whisker plot of %d model coefficients with %.0f%% confidence",
        "intervals, against a reference line at zero. %s has the largest effect,",
        "at %.1f mpg."
      ),
      nrow(.terms),
      100 * conf_level,
      .terms$term[which.max(abs(.terms$estimate))],
      .terms$estimate[which.max(abs(.terms$estimate))]
    )
  ) +
  theme_mori()
