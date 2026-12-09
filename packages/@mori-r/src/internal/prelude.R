# The persistent R worker behind one @mori/r runtime.
#
# Reads one JSON request per line from file descriptor 3 and writes one JSON event per
# line back to it, keeping stdin, stdout, and stderr apart from the protocol stream.
# Descriptor 3 is a socket, which Linux does not open by its /dev/fd path, so two `cat`
# processes that inherit it relay each direction. Each cell executes in a fresh environment populated from the runtime
# namespace `NS`, so private variables stay local while bound outputs persist across
# cells. SIGINT interrupts the running cell without terminating the R process.

suppressPackageStartupMessages({
  library(jsonlite)
})

options(
  width = 100L,
  scipen = 6L,
  warn = 1L,
  crayon.enabled = FALSE,
  cli.num_colors = 1L
)

.mori_ctrl <- pipe("exec cat >&3", open = "wb")
.mori_commands <- pipe("exec cat <&3", open = "r")
.mori_ns <- new.env(parent = emptyenv())
.mori_default_width <- 7.5
.mori_default_height <- 4.5

.mori_send <- function(payload) {
  line <- jsonlite::toJSON(
    payload,
    auto_unbox = TRUE,
    null = "null",
    na = "null",
    digits = NA,
    force = TRUE
  )
  writeLines(line, con = .mori_ctrl, useBytes = TRUE)
  flush(.mori_ctrl)
}

.mori_load_theme <- function() {
  raw <- Sys.getenv("MORI_CHART_THEME", unset = "")
  if (nzchar(raw)) {
    parsed <- tryCatch(jsonlite::fromJSON(raw, simplifyVector = TRUE), error = function(e) NULL)
    if (is.list(parsed) && !is.null(parsed$ink)) {
      return(parsed)
    }
  }
  list(
    ink = "#111a4a",
    text = "#3b3e47",
    muted = "#6f737d",
    axis = "#b9bdc7",
    grid = "#e9eaee",
    wash = "#f4f5f8",
    paper = "#ffffff",
    series = c(
      "#009172",
      "#5366ce",
      "#d16022",
      "#8c54b2",
      "#b7810f",
      "#0e84b7",
      "#bf4a7f",
      "#60892c"
    )
  )
}

.mori_theme <- .mori_load_theme()

# Public mori helper object available to every cell via the global environment.
mori <- list(
  theme = .mori_theme,
  live = function(value, ...) value,
  load = function(handle) stop("mori$load must be the only statement in a cell"),
  export = function(value) stop("mori$export must be the only statement in a cell"),
  md = function(...) {
    text <- paste0(c(...), collapse = "\n")
    structure(list(mimetype = "text/markdown", data = text), class = "mori_media")
  },
  html = function(...) {
    text <- paste0(c(...), collapse = "\n")
    structure(list(mimetype = "text/html", data = text), class = "mori_media")
  },
  svg = function(text, alt = NULL) {
    structure(
      list(mimetype = "image/svg+xml", data = paste0(text, collapse = "\n"), alt = alt),
      class = "mori_media"
    )
  },
  plot = function(plot, width = .mori_default_width, height = .mori_default_height, alt = NULL) {
    structure(
      list(
        plot = plot,
        width = as.numeric(width)[1],
        height = as.numeric(height)[1],
        alt = if (is.null(alt)) NULL else as.character(alt)[1]
      ),
      class = "mori_plot"
    )
  }
)

theme_mori <- function(base_size = 13, base_family = "sans") {
  if (!requireNamespace("ggplot2", quietly = TRUE)) {
    stop("ggplot2 is required for theme_mori()")
  }
  th <- .mori_theme
  ggplot2::theme_minimal(base_size = base_size, base_family = base_family) +
    ggplot2::theme(
      plot.background = ggplot2::element_rect(fill = "transparent", colour = NA),
      panel.background = ggplot2::element_rect(fill = "transparent", colour = NA),
      panel.border = ggplot2::element_blank(),
      panel.grid.major.y = ggplot2::element_line(colour = th$grid, linewidth = 0.45),
      panel.grid.major.x = ggplot2::element_blank(),
      panel.grid.minor = ggplot2::element_blank(),
      axis.line.x = ggplot2::element_line(colour = th$axis, linewidth = 0.5),
      axis.line.y = ggplot2::element_blank(),
      axis.ticks.x = ggplot2::element_line(colour = th$axis, linewidth = 0.45),
      axis.ticks.y = ggplot2::element_blank(),
      axis.ticks.length = ggplot2::unit(3.5, "pt"),
      text = ggplot2::element_text(colour = th$text),
      axis.title = ggplot2::element_text(colour = th$text, size = ggplot2::rel(0.92)),
      axis.title.x = ggplot2::element_text(margin = ggplot2::margin(t = 8)),
      axis.title.y = ggplot2::element_text(margin = ggplot2::margin(r = 8)),
      axis.text = ggplot2::element_text(colour = th$muted, size = ggplot2::rel(0.86)),
      plot.title = ggplot2::element_text(
        colour = th$ink,
        face = "bold",
        size = ggplot2::rel(1.22),
        hjust = 0,
        margin = ggplot2::margin(b = 4)
      ),
      plot.subtitle = ggplot2::element_text(
        colour = th$muted,
        size = ggplot2::rel(0.95),
        hjust = 0,
        margin = ggplot2::margin(b = 12)
      ),
      plot.caption = ggplot2::element_text(
        colour = th$muted,
        size = ggplot2::rel(0.82),
        hjust = 0,
        margin = ggplot2::margin(t = 10)
      ),
      plot.title.position = "plot",
      plot.caption.position = "plot",
      plot.margin = ggplot2::margin(t = 10, r = 14, b = 10, l = 10),
      legend.position = "top",
      legend.justification = "left",
      legend.background = ggplot2::element_rect(fill = "transparent", colour = NA),
      legend.key = ggplot2::element_rect(fill = "transparent", colour = NA),
      legend.title = ggplot2::element_text(colour = th$text, size = ggplot2::rel(0.88), face = "bold"),
      legend.text = ggplot2::element_text(colour = th$muted, size = ggplot2::rel(0.86)),
      legend.margin = ggplot2::margin(t = 0, r = 0, b = 6, l = 0),
      strip.background = ggplot2::element_rect(fill = th$wash, colour = NA),
      strip.text = ggplot2::element_text(
        colour = th$ink,
        face = "bold",
        size = ggplot2::rel(0.88),
        hjust = 0,
        margin = ggplot2::margin(t = 5, r = 8, b = 5, l = 8)
      )
    )
}

scale_color_mori <- function(...) {
  if (!requireNamespace("ggplot2", quietly = TRUE)) {
    stop("ggplot2 is required for scale_color_mori()")
  }
  ggplot2::discrete_scale(
    "colour",
    palette = function(n) rep_len(.mori_theme$series, n),
    ...
  )
}

scale_colour_mori <- scale_color_mori

scale_fill_mori <- function(...) {
  if (!requireNamespace("ggplot2", quietly = TRUE)) {
    stop("ggplot2 is required for scale_fill_mori()")
  }
  ggplot2::discrete_scale(
    "fill",
    palette = function(n) rep_len(.mori_theme$series, n),
    ...
  )
}

.mori_truncate <- function(text, limit = 120L) {
  clean <- gsub("[\r\n]+", " ", text)
  clean <- trimws(clean)
  if (nchar(clean) > limit) {
    paste0(substr(clean, 1L, limit - 1L), "\u2026")
  } else {
    clean
  }
}

.mori_describe <- function(name, value) {
  cls <- class(value)[1]
  if (is.null(value)) {
    return(list(name = name, type = "NULL", preview = "NULL"))
  }
  if (is.data.frame(value)) {
    cols <- names(value)
    shown <- if (length(cols) > 4L) {
      paste0(paste(cols[1:4], collapse = ", "), ", ...")
    } else {
      paste(cols, collapse = ", ")
    }
    return(list(
      name = name,
      type = "data.frame",
      preview = .mori_truncate(sprintf("%d x %d data.frame (%s)", nrow(value), ncol(value), shown))
    ))
  }
  if (inherits(value, "ggplot")) {
    title <- value$labels$title
    preview <- if (is.character(title) && length(title) == 1L && nzchar(title)) {
      paste0("ggplot: ", title)
    } else {
      "ggplot"
    }
    return(list(name = name, type = "ggplot", preview = .mori_truncate(preview)))
  }
  if (inherits(value, "mori_plot")) {
    return(list(name = name, type = "mori_plot", preview = .mori_truncate(value$alt %||% "mori_plot")))
  }
  if (inherits(value, "mori_media")) {
    return(list(name = name, type = value$mimetype, preview = value$mimetype))
  }
  if (is.function(value)) {
    args <- names(formals(value))
    return(list(
      name = name,
      type = "function",
      preview = .mori_truncate(paste0("function(", paste(args, collapse = ", "), ")"))
    ))
  }
  if (is.atomic(value) && length(value) == 1L) {
    preview <- if (is.na(value)) {
      "NA"
    } else if (is.character(value)) {
      paste0("\"", value, "\"")
    } else {
      as.character(value)
    }
    return(list(name = name, type = cls, preview = .mori_truncate(preview)))
  }
  if (is.atomic(value)) {
    head_vals <- utils::head(value, 5L)
    shown <- paste(as.character(head_vals), collapse = ", ")
    if (length(value) > 5L) {
      shown <- paste0(shown, ", ...")
    }
    return(list(
      name = name,
      type = sprintf("%s[%d]", cls, length(value)),
      preview = .mori_truncate(paste0("[", shown, "]"))
    ))
  }
  if (is.list(value) && identical(cls, "list")) {
    nms <- names(value)
    desc <- if (!is.null(nms)) {
      paste0("list(", paste(utils::head(nms, 4L), collapse = ", "), if (length(nms) > 4L) ", ..." else "", ")")
    } else {
      sprintf("list[%d]", length(value))
    }
    return(list(name = name, type = "list", preview = .mori_truncate(desc)))
  }
  summary_text <- tryCatch(
    paste(utils::head(utils::capture.output(print(value)), 1L), collapse = " "),
    error = function(e) cls
  )
  list(name = name, type = cls, preview = .mori_truncate(summary_text))
}

`%||%` <- function(a, b) if (is.null(a)) b else a

.mori_normalize_df <- function(df) {
  out <- as.data.frame(df, stringsAsFactors = FALSE)
  for (col in names(out)) {
    v <- out[[col]]
    if (inherits(v, "POSIXt")) {
      out[[col]] <- ifelse(is.na(v), NA_character_, format(v, "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"))
    } else if (inherits(v, "Date")) {
      out[[col]] <- ifelse(is.na(v), NA_character_, format(v, "%Y-%m-%d"))
    } else if (is.factor(v)) {
      out[[col]] <- as.character(v)
    } else if (is.numeric(v)) {
      v[!is.finite(v)] <- NA_real_
      out[[col]] <- v
    }
  }
  out
}

.mori_df_rows <- function(df) {
  norm <- .mori_normalize_df(df)
  cols <- names(norm)
  n <- nrow(norm)
  if (n == 0L) {
    return(list(columns = as.list(cols), rows = list()))
  }
  rows <- lapply(seq_len(n), function(i) {
    row <- lapply(cols, function(col) {
      val <- norm[[col]][[i]]
      if (length(val) == 1L && is.na(val)) NULL else val
    })
    names(row) <- cols
    row
  })
  list(columns = as.list(cols), rows = rows)
}

.mori_is_plot_object <- function(val) {
  inherits(val, "ggplot") || inherits(val, "patchwork") || inherits(val, "trellis")
}

.mori_plot_alt <- function(val) {
  if (inherits(val, "ggplot")) {
    alt <- tryCatch(ggplot2::get_alt_text(val), error = function(e) NULL)
    if (is.character(alt) && length(alt) == 1L && nzchar(trimws(alt))) {
      return(alt)
    }
    title <- val$labels$title
    if (is.character(title) && length(title) == 1L && nzchar(trimws(title))) {
      return(title)
    }
  }
  NULL
}

.mori_render_plot <- function(val, width = .mori_default_width, height = .mori_default_height, alt = NULL) {
  if (!requireNamespace("svglite", quietly = TRUE)) {
    stop("svglite is required to render R plots as SVG")
  }
  tmp <- tempfile(fileext = ".svg")
  on.exit(unlink(tmp), add = TRUE)
  svglite::svglite(tmp, width = width, height = height, bg = "transparent", standalone = TRUE)
  dev_id <- grDevices::dev.cur()
  on.exit({
    if (dev_id %in% grDevices::dev.list()) {
      invisible(grDevices::dev.off(dev_id))
    }
  }, add = TRUE)
  print(val)
  invisible(grDevices::dev.off(dev_id))
  if (!file.exists(tmp) || file.info(tmp)$size == 0) {
    return(NULL)
  }
  svg <- paste(readLines(tmp, warn = FALSE), collapse = "\n")
  resolved_alt <- alt %||% .mori_plot_alt(val)
  list(svg = svg, alt = resolved_alt)
}

.mori_is_json_safe <- function(val) {
  if (is.null(val)) return(TRUE)
  if (is.function(val) || is.environment(val) || is.call(val) || is.name(val) || is.expression(val)) {
    return(FALSE)
  }
  if (inherits(val, "externalptr") || inherits(val, "ggplot") || inherits(val, "mori_media") || inherits(val, "mori_plot")) {
    return(FALSE)
  }
  if (is.data.frame(val)) {
    return(all(vapply(val, function(col) {
      if (is.numeric(col) && any(is.infinite(col) | is.nan(col))) {
        return(FALSE)
      }
      is.atomic(col) || is.factor(col) || inherits(col, "Date") || inherits(col, "POSIXt")
    }, logical(1))))
  }
  if (is.atomic(val)) {
    if (is.numeric(val) && any(is.infinite(val) | is.nan(val))) {
      return(FALSE)
    }
    return(TRUE)
  }
  if (is.list(val)) {
    if (!identical(class(val), "list")) return(FALSE)
    return(all(vapply(val, .mori_is_json_safe, logical(1))))
  }
  FALSE
}

.mori_export_value <- function(name) {
  if (!exists(name, envir = .mori_ns, inherits = FALSE)) {
    return(list(status = "failed", name = "TransferError", message = paste0(name, " is not bound in r"), traceback = paste0("TransferError: ", name, " is not bound in r"), line = NULL))
  }
  val <- get(name, envir = .mori_ns, inherits = FALSE)
  if (!.mori_is_json_safe(val)) {
    msg <- sprintf("Cannot serialize %s (%s) across engines", name, class(val)[1])
    return(list(status = "failed", name = "TransferError", message = msg, traceback = paste0("TransferError: ", msg), line = NULL))
  }
  is_df <- is.data.frame(val)
  encoded <- if (is_df) {
    jsonlite::toJSON(.mori_normalize_df(val), dataframe = "rows", auto_unbox = TRUE, na = "null", null = "null", digits = NA)
  } else {
    jsonlite::toJSON(val, auto_unbox = TRUE, na = "null", null = "null", digits = NA)
  }
  list(status = "succeeded", json = as.character(encoded), isDataFrame = is_df, variables = list())
}

.mori_load_value <- function(name, text) {
  val <- tryCatch(
    jsonlite::fromJSON(text, simplifyDataFrame = TRUE, simplifyVector = TRUE),
    error = function(e) structure(list(message = conditionMessage(e)), class = "mori_load_err")
  )
  if (inherits(val, "mori_load_err")) {
    msg <- paste0("Failed to decode JSON for ", name, ": ", val$message)
    return(list(status = "failed", name = "TransferError", message = msg, traceback = msg, line = NULL))
  }
  assign(name, val, envir = .mori_ns)
  list(status = "succeeded", output = NULL, variables = list(.mori_describe(name, val)))
}

.mori_run_cell <- function(req) {
  execution_id <- req$executionId
  code <- req$source
  inputs <- as.character(req$inputs %||% character())
  outputs <- as.character(req$outputs %||% character())
  track <- as.character(req$track %||% character())

  env <- new.env(parent = globalenv())
  snapshots <- list()
  for (nm in inputs) {
    if (exists(nm, envir = .mori_ns, inherits = FALSE)) {
      val <- get(nm, envir = .mori_ns, inherits = FALSE)
      assign(nm, val, envir = env)
      if (nm %in% track) {
        snapshots[[nm]] <- val
      }
    }
  }

  # Set up stdout/stderr capture connections.
  out_buf <- character()
  err_buf <- character()
  out_con <- NULL
  err_con <- NULL
  base_svg_file <- NULL
  base_dev <- NULL
  cleaned <- FALSE

  cleanup <- function() {
    if (cleaned) {
      return(invisible(NULL))
    }
    cleaned <<- TRUE
    while (sink.number(type = "message") > 2L) {
      sink(type = "message")
    }
    if (sink.number(type = "output") > 0L) {
      sink(type = "output")
    }
    if (!is.null(out_con)) {
      try(close(out_con), silent = TRUE)
    }
    if (!is.null(err_con)) {
      try(close(err_con), silent = TRUE)
    }
    if (!is.null(base_dev) && base_dev %in% grDevices::dev.list()) {
      try(invisible(grDevices::dev.off(base_dev)), silent = TRUE)
    }
  }

  on.exit({
    cleanup()
    if (!is.null(base_svg_file) && file.exists(base_svg_file)) {
      unlink(base_svg_file)
    }
  }, add = TRUE)

  out_con <- textConnection("out_buf", open = "w", local = TRUE)
  err_con <- textConnection("err_buf", open = "w", local = TRUE)
  sink(out_con, type = "output")
  sink(err_con, type = "message")

  # Open a passive svglite device to catch base R graphics calls if svglite is installed.
  if (isTRUE(.mori_has_svglite)) {
    base_svg_file <- tempfile(fileext = ".svg")
    svglite::svglite(base_svg_file, width = .mori_default_width, height = .mori_default_height, bg = "transparent", standalone = TRUE)
    base_dev <- grDevices::dev.cur()
  }

  last_val <- NULL
  last_vis <- FALSE
  err_info <- NULL
  interrupted <- FALSE
  # The line of the cell's top-level statement that is running. A function defined in
  # another cell carries source lines of that cell, so errors report this line instead.
  current <- NULL

  failure <- function(e) {
    msg <- conditionMessage(e)
    call <- conditionCall(e)
    list(
      name = class(e)[1],
      message = msg,
      traceback = if (is.null(call)) {
        paste0("Error: ", msg)
      } else {
        paste0("Error in ", deparse1(call), ": ", msg)
      },
      line = current
    )
  }

  tryCatch(
    withCallingHandlers(
      {
        exprs <- parse(text = code, keep.source = TRUE)
        lines <- attr(exprs, "srcref")
        for (i in seq_along(exprs)) {
          current <- lines[[i]][[1L]]
          res <- withVisible(eval(exprs[[i]], envir = env))
          last_val <- res$value
          last_vis <- res$visible
        }
      },
      error = function(e) {
        err_info <<- failure(e)
      }
    ),
    interrupt = function(e) {
      interrupted <<- TRUE
    },
    error = function(e) {
      if (is.null(err_info)) {
        err_info <<- failure(e)
      }
    }
  )

  # Close sinks and base graphics device before reading captured output.
  cleanup()

  if (length(out_buf) > 0L) {
    .mori_send(list(
      kind = "console",
      executionId = execution_id,
      stream = "stdout",
      text = paste0(paste(out_buf, collapse = "\n"), "\n")
    ))
  }
  if (length(err_buf) > 0L) {
    .mori_send(list(
      kind = "console",
      executionId = execution_id,
      stream = "stderr",
      text = paste0(paste(err_buf, collapse = "\n"), "\n")
    ))
  }

  base_svg <- NULL
  if (!is.null(base_svg_file)) {
    if (file.exists(base_svg_file) && file.info(base_svg_file)$size > 0) {
      base_svg <- paste(readLines(base_svg_file, warn = FALSE), collapse = "\n")
    }
    unlink(base_svg_file)
  }

  # Track mutations to existing namespace bindings (used by scratch execute).
  updated <- list()
  for (nm in track) {
    if (exists(nm, envir = env, inherits = FALSE)) {
      new_val <- get(nm, envir = env, inherits = FALSE)
      if (!identical(new_val, snapshots[[nm]])) {
        assign(nm, new_val, envir = .mori_ns)
        updated[[length(updated) + 1L]] <- .mori_describe(nm, new_val)
      }
    }
  }

  if (interrupted) {
    return(list(status = "cancelled", updated = updated))
  }

  if (!is.null(err_info)) {
    return(list(
      status = "failed",
      name = err_info$name,
      message = err_info$message,
      traceback = err_info$traceback,
      line = err_info$line,
      updated = updated
    ))
  }

  # Bind declared outputs into persistent namespace.
  variables <- list()
  for (nm in outputs) {
    if (exists(nm, envir = env, inherits = FALSE)) {
      val <- get(nm, envir = env, inherits = FALSE)
    } else if (exists(nm, envir = globalenv(), inherits = FALSE)) {
      # A top-level `<<-` assigns past the cell's environment into the global one.
      val <- get(nm, envir = globalenv(), inherits = FALSE)
      rm(list = nm, envir = globalenv())
    } else {
      next
    }
    assign(nm, val, envir = .mori_ns)
    variables[[length(variables) + 1L]] <- .mori_describe(nm, val)
  }

  # Format visible output, plot, data.frame, or media.
  output_media <- NULL
  output_svg <- NULL
  output_alt <- NULL
  output_table <- NULL

  if (last_vis && !is.null(last_val)) {
    if (inherits(last_val, "mori_media")) {
      if (identical(last_val$mimetype, "image/svg+xml")) {
        output_svg <- last_val$data
        output_alt <- last_val$alt
      } else {
        output_media <- list(mimetype = last_val$mimetype, data = last_val$data)
      }
    } else if (inherits(last_val, "mori_plot")) {
      rendered <- tryCatch(
        .mori_render_plot(last_val$plot, width = last_val$width, height = last_val$height, alt = last_val$alt),
        error = function(e) structure(list(message = conditionMessage(e)), class = "mori_plot_err")
      )
      if (inherits(rendered, "mori_plot_err")) {
        return(list(
          status = "failed",
          name = "PlotError",
          message = rendered$message,
          traceback = paste0("PlotError: ", rendered$message),
          line = NULL,
          updated = updated
        ))
      }
      if (!is.null(rendered)) {
        output_svg <- rendered$svg
        output_alt <- rendered$alt
      }
    } else if (.mori_is_plot_object(last_val)) {
      rendered <- tryCatch(
        .mori_render_plot(last_val),
        error = function(e) structure(list(message = conditionMessage(e)), class = "mori_plot_err")
      )
      if (inherits(rendered, "mori_plot_err")) {
        return(list(
          status = "failed",
          name = "PlotError",
          message = rendered$message,
          traceback = paste0("PlotError: ", rendered$message),
          line = NULL,
          updated = updated
        ))
      }
      if (!is.null(rendered)) {
        output_svg <- rendered$svg
        output_alt <- rendered$alt
      }
    } else if (is.data.frame(last_val)) {
      output_table <- .mori_df_rows(last_val)
    } else if (is.atomic(last_val) && length(last_val) == 1L && is.null(attributes(last_val))) {
      # One plain value reads as itself, as other engines show it, without `[1]`.
      output_media <- list(mimetype = "text/plain", data = if (is.na(last_val)) "NA" else format(last_val))
    } else {
      printed <- paste(utils::capture.output(print(last_val)), collapse = "\n")
      if (nzchar(printed)) {
        output_media <- list(mimetype = "text/plain", data = printed)
      }
    }
  } else if (!is.null(base_svg)) {
    output_svg <- base_svg
  }

  list(
    status = "succeeded",
    output = output_media,
    svg = output_svg,
    alt = output_alt,
    table = output_table,
    variables = variables,
    updated = updated
  )
}

# Preload svglite check once at startup so the first cell does not pay namespace load time.
.mori_has_svglite <- requireNamespace("svglite", quietly = TRUE)

# Attach the packages the document's `library()` calls name, so a cell that runs alone
# after a restart finds them. A package that fails to attach fails its own cell later.
local({
  for (package in strsplit(Sys.getenv("MORI_R_ATTACH"), "\n", fixed = TRUE)[[1L]]) {
    try(
      suppressPackageStartupMessages(library(package, character.only = TRUE)),
      silent = TRUE
    )
  }
})

.mori_extract_id <- function(raw_line) {
  m <- regexec('"id"\\s*:\\s*([0-9]+)', raw_line)
  parts <- regmatches(raw_line, m)[[1L]]
  if (length(parts) >= 2L) {
    return(as.integer(parts[[2L]]))
  }
  NULL
}

# Main request loop. Announce ready only after entering the outer tryCatch so
# SIGINT can never escape to R's non-interactive top-level halt handler.
.mori_done <- FALSE
.mori_line <- NULL
.mori_req_id <- NULL

.mori_handle_interrupt <- function(e) {
  # Ensure no stray sinks survive if SIGINT arrived during setup or teardown.
  while (sink.number(type = "message") > 2L) {
    sink(type = "message")
  }
  while (sink.number(type = "output") > 0L) {
    sink(type = "output")
  }
  active_id <- .mori_req_id
  if (is.null(active_id) && !is.null(.mori_line)) {
    active_id <- .mori_extract_id(.mori_line)
  }
  if (!is.null(active_id)) {
    .mori_req_id <<- NULL
    try(
      .mori_send(list(
        kind = "done",
        id = active_id,
        status = "cancelled",
        updated = list()
      )),
      silent = TRUE
    )
  }
}

.mori_step <- function() {
  line <- readLines(.mori_commands, n = 1L, warn = FALSE)
  if (length(line) == 0L) {
    .mori_done <<- TRUE
    return(invisible(NULL))
  }
  if (!nzchar(line)) {
    return(invisible(NULL))
  }
  .mori_line <<- line
  .mori_req_id <<- .mori_extract_id(line)
  req <- tryCatch(
    jsonlite::fromJSON(line, simplifyVector = TRUE),
    error = function(e) NULL
  )
  if (is.null(req) || is.null(req$kind)) {
    return(invisible(NULL))
  }

  kind <- req$kind
  if (identical(kind, "forget")) {
    nms <- as.character(req$names %||% character())
    existing <- nms[vapply(nms, exists, logical(1), envir = .mori_ns, inherits = FALSE)]
    if (length(existing) > 0L) {
      rm(list = existing, envir = .mori_ns)
    }
    return(invisible(NULL))
  }

  if (identical(kind, "assign")) {
    val <- tryCatch(
      jsonlite::fromJSON(req$text, simplifyDataFrame = TRUE, simplifyVector = TRUE),
      error = function(e) NULL
    )
    if (!is.null(val) || identical(trimws(req$text), "null")) {
      assign(req$name, val, envir = .mori_ns)
    }
    return(invisible(NULL))
  }

  req_id <- req$id %||% .mori_req_id %||% 0L
  .mori_req_id <<- req_id
  # The engine interrupts an execution only after this event, so SIGINT always lands
  # inside a request rather than in the read of the next one.
  .mori_send(list(kind = "started", id = req_id))
  reply <- if (identical(kind, "run")) {
    .mori_run_cell(req)
  } else if (identical(kind, "load")) {
    .mori_load_value(req$name, req$text)
  } else if (identical(kind, "export") || identical(kind, "read")) {
    .mori_export_value(req$name)
  } else {
    list(status = "failed", name = "Error", message = paste0("Unknown request kind: ", kind), traceback = "", line = NULL)
  }

  reply$kind <- "done"
  reply$id <- req_id
  .mori_req_id <<- NULL
  .mori_send(reply)
}

.mori_run_loop <- function() {
  while (!.mori_done) {
    .mori_line <<- NULL
    .mori_req_id <<- NULL
    tryCatch(
      .mori_step(),
      interrupt = .mori_handle_interrupt
    )
  }
}

.mori_main <- function() {
  sent_ready <- FALSE
  while (!.mori_done) {
    tryCatch(
      {
        if (!sent_ready) {
          sent_ready <- TRUE
          .mori_send(list(
            kind = "ready",
            version = paste0("R ", R.version$major, ".", R.version$minor)
          ))
        }
        .mori_run_loop()
      },
      interrupt = .mori_handle_interrupt
    )
  }
}

.mori_main()

try(close(.mori_ctrl), silent = TRUE)
try(close(.mori_commands), silent = TRUE)
