# The persistent R worker behind one @mori/r runtime.
#
# Reads one JSON request per line from file descriptor 3 and writes one JSON event per
# line back to it, keeping stdin, stdout, and stderr apart from the protocol stream.
# Descriptor 3 is a socket, which Linux does not open by its /dev/fd path, so two `cat`
# processes that inherit it relay each direction. Each cell executes in a fresh environment populated from the runtime
# namespace `NS`, so private variables stay local while bound outputs persist across
# cells.
#
# SIGINT interrupts the running cell without terminating the R process. The request loop
# runs under `suspendInterrupts()`, and only `.mori_interruptible` lets an interrupt in,
# so none can cut short the read of a request, a binding, or a reply. Whatever takes long
# has to run inside it, since the host kills a worker that holds an interrupt off, and its
# values with it. One that arrives too late stays pending until the host's `sync` request
# uses it up.
#
# What a cell prints and the messages it writes go straight to stdout and stderr, which
# the host reads while the cell runs, so R holds none of it. Both streams carry a mark
# before each reply, which tells the host that it read everything the request wrote.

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

# The host interrupts the commands that cells wait for, and the relays outlive that.
#
# The relay of the commands reads to the end once the host closed its side, as it does to
# end the worker and as the system does when the host was killed. A busy R would not
# notice, so the relay ends its process group and the groups that `pipe()` gives the
# commands it starts, then removes R's temporary files.
.mori_ctrl <- pipe("trap '' INT; exec cat >&3", open = "wb")
.mori_commands <- pipe(
  r"(
    trap '' INT
    cat <&3
    set -- "-$PPID"
    for group in $(ps -axo ppid=,pgid= | sed -n "s/^ *$PPID  *//p"); do
      [ "$group" = "$$" ] || set -- "$@" "-$group"
    done
    kill -KILL "$@" 2>/dev/null
    [ -z "$MORI_R_TEMPORARY" ] || rm -rf -- "$MORI_R_TEMPORARY"
  )",
  open = "r"
)
.mori_told <- file.path(Sys.getenv("MORI_R_TEMPORARY"), "interrupted")
Sys.unsetenv("MORI_R_TEMPORARY")

# R ignores `SIGINT` while it waits for a command, so a cell that runs one after another
# could miss every one. The host also leaves a file for as long as an interrupted request
# goes on, and the functions that run commands look for it: `system()` and `system2()`,
# which others such as `untar()` call, `pipe()`, and `close()`, which waits for the command
# of one. R by itself looks for an interrupt only every thousand steps, which takes a loop
# around a command too long.
local({
  # Loaded now, since an interrupt while R loads a package keeps it from ever loading.
  pskill <- tools::pskill
  sigint <- tools::SIGINT
  check <- function() {
    if (file.exists(.mori_told)) {
      pskill(Sys.getpid(), sigint)
      # A loop this long checks for an interrupt.
      for (i in 1:5000) NULL
    }
  }
  for (name in c("system", "system2", "pipe", "close.connection")) {
    checked <- get(name, envir = baseenv())
    statements <- as.list(body(checked))
    if (!identical(statements[[1L]], as.name("{"))) {
      statements <- list(as.name("{"), body(checked))
    }
    # Right before the last statement, which runs the command, so that it stays the
    # function's own call and an earlier `on.exit()` stays in place.
    body(checked) <- as.call(append(
      statements,
      list(bquote(on.exit(.(check)(), add = TRUE))),
      after = length(statements) - 1L
    ))
    unlockBinding(name, baseenv())
    assign(name, checked, envir = baseenv())
    lockBinding(name, baseenv())
    # A call of `close()` finds its method here.
    methods <- get(".__S3MethodsTable__.", envir = baseenv())
    if (exists(name, envir = methods, inherits = FALSE)) {
      assign(name, checked, envir = methods)
    }
  }
})
.mori_ns <- new.env(parent = emptyenv())
.mori_default_width <- 7.5
.mori_default_height <- 4.5

.mori_mark <- Sys.getenv("MORI_R_MARK")
Sys.unsetenv("MORI_R_MARK")

# Enough digits for a double to read back. `NA` would keep fifteen and round the rest.
.mori_digits <- I(17)

.mori_encode <- function(payload) {
  as.character(jsonlite::toJSON(
    payload,
    auto_unbox = TRUE,
    null = "null",
    na = "null",
    digits = .mori_digits,
    force = TRUE
  ))
}

.mori_write <- function(line) {
  writeLines(line, con = .mori_ctrl, useBytes = TRUE)
  flush(.mori_ctrl)
}

.mori_send <- function(payload) .mori_write(.mori_encode(payload))

# Ends any sink a cell left open, so later output reaches the process streams.
.mori_unsink <- function() {
  if (sink.number(type = "message") != 2L) {
    sink(type = "message")
  }
  while (sink.number(type = "output") > 0L) {
    sink(type = "output")
  }
}

# Evaluates `expr` so that an interrupt can end it, and answers `.mori_stopped` when one did.
.mori_stopped <- structure(list(), class = "mori_stopped")
.mori_interruptible <- function(expr) {
  tryCatch(
    withCallingHandlers(
      allowInterrupts(expr),
      interrupt = function(e) suspendInterrupts(.mori_send(list(kind = "interrupted")))
    ),
    interrupt = function(e) .mori_stopped
  )
}
.mori_is_stopped <- function(value) inherits(value, "mori_stopped")

# Answers a request, and binds `reply$bind`, the values it leaves in the namespace.
#
# A large table takes seconds to encode, so an interrupt can end that. The answer is then
# `cancelled` and binds nothing.
.mori_reply <- function(id, reply) {
  if (.mori_is_stopped(reply)) {
    reply <- list(status = "cancelled")
  }
  bind <- reply$bind
  reply$bind <- NULL
  encode <- function(reply) .mori_encode(c(reply, list(kind = "done", id = id)))
  line <- .mori_interruptible(tryCatch(encode(reply), error = identity))

  if (is.character(line)) {
    for (nm in names(bind)) {
      assign(nm, bind[[nm]], envir = .mori_ns)
    }
  } else {
    other <- if (.mori_is_stopped(line)) {
      list(status = "cancelled")
    } else {
      .mori_failed(class(line)[1], paste(conditionMessage(line), collapse = "\n"))
    }
    line <- encode(c(other, list(updated = reply$updated %||% list())))
  }

  # Both output streams carry the mark that ends the request's output before the answer.
  .mori_unsink()
  mark <- paste0(.mori_mark, id, "\n")
  cat(mark, file = stdout())
  flush(stdout())
  cat(mark, file = stderr())
  flush(stderr())
  .mori_write(line)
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
    ink = "#0f2a23",
    text = "#38433e",
    muted = "#68736d",
    axis = "#b4beb7",
    grid = "#e6ebe6",
    wash = "#f2f6f0",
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

# Closes what cells opened, as R's own does, and keeps the connections to the host.
closeAllConnections <- function() {
  .mori_unsink()
  kept <- c(0L, 1L, 2L, as.integer(.mori_ctrl), as.integer(.mori_commands))
  for (id in setdiff(getAllConnections(), kept)) {
    close(getConnection(id))
  }
  invisible()
}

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

# Spells instants, dates, and bytes as @mori/relations/Text does.
.mori_instant <- function(v) {
  # A double holds a moment to about a microsecond.
  micros <- round(as.numeric(as.POSIXct(v)) * 1e6)
  whole <- floor(micros / 1e6)
  fraction <- sub("0+$", "", sprintf("%06.0f", micros - whole * 1e6))
  text <- format(as.POSIXct(whole, origin = "1970-01-01", tz = "UTC"), "%Y-%m-%dT%H:%M:%S", tz = "UTC")
  ifelse(is.na(micros), NA_character_, paste0(text, ifelse(nzchar(fraction), ".", ""), fraction, "Z"))
}

.mori_normalize <- function(v) {
  if (inherits(v, "POSIXt")) return(.mori_instant(v))
  if (inherits(v, "Date")) return(ifelse(is.na(v), NA_character_, format(v, "%Y-%m-%d")))
  if (is.factor(v)) return(as.character(v))
  if (is.raw(v)) return(paste0("0x", paste(as.character(v), collapse = "")))
  if (is.data.frame(v)) return(.mori_normalize_df(v))
  if (is.list(v)) {
    v[] <- lapply(v, function(item) if (is.null(item)) NULL else .mori_normalize(item))
    return(v)
  }
  v
}

.mori_normalize_df <- function(df) {
  out <- as.data.frame(df, stringsAsFactors = FALSE)
  for (col in names(out)) {
    v <- out[[col]]
    if (is.raw(v)) {
      out[[col]] <- paste0("0x", as.character(v))
    } else if (inherits(v, "POSIXt") || inherits(v, "Date") || is.factor(v)) {
      out[[col]] <- .mori_normalize(v)
    }
  }
  out
}

# A cell for JSON, which has no form for a number that is not finite, so the host reads
# its text back as a number. NA alone is a missing value.
.mori_cell <- function(val) {
  if (length(val) != 1L) return(val)
  if (is.numeric(val)) {
    if (is.nan(val)) return("NaN")
    if (is.infinite(val)) return(if (val > 0) "Infinity" else "-Infinity")
  }
  if (is.na(val)) NULL else val
}

# The most a table may hold for people to page it, as `Rows.refusal` in `@mori/relations`
# says. The host gets the first rows of a larger one, which it draws.
.mori_holds <- function(rows, columns) {
  rows <= 1000000 && columns <= 2048 && rows * columns * 8 <= 128 * 1024^2
}
.mori_drawn <- 50L

# Writes the columns of a data frame one after another to a file of its own, which the
# host reads and deletes. Numbers travel as the bytes R keeps, where NA stays apart from
# NaN, and any other column as one JSON array.
.mori_frame <- function(df) {
  rows <- nrow(df)
  if (!.mori_holds(rows, ncol(df))) {
    df <- utils::head(as.data.frame(df, stringsAsFactors = FALSE), .mori_drawn)
  }
  norm <- .mori_normalize_df(df)
  shown <- nrow(norm)
  path <- tempfile("table-")
  out <- file(path, "wb")
  written <- FALSE
  # An interrupt leaves no file behind, since the host never hears of it.
  on.exit({
    close(out)
    if (!written) unlink(path)
  }, add = TRUE)
  columns <- lapply(seq_along(norm), function(i) {
    col <- norm[[i]]
    plain <- is.atomic(col) && !is.object(col) && is.null(dim(col))
    if (plain && is.numeric(col)) {
      size <- if (is.integer(col)) 4L else 8L
      writeBin(as.vector(col), out, size = size, endian = "little")
      kind <- if (is.integer(col)) "integer" else "double"
      return(list(name = names(norm)[[i]], kind = kind, bytes = size * shown, numeric = TRUE))
    }
    if (!plain || is.complex(col)) {
      col <- lapply(seq_len(shown), function(row) .mori_cell(norm[[i]][[row]]))
    }
    text <- charToRaw(enc2utf8(.mori_encode(I(col))))
    writeBin(text, out)
    list(name = names(norm)[[i]], kind = "json", bytes = length(text), numeric = is.numeric(norm[[i]]))
  })
  written <- TRUE
  list(rows = rows, path = path, columns = columns)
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

# Whether a value can cross. `rows` lets a data frame hold numbers that are not finite,
# which it carries as a table and JSON alone could not.
.mori_is_json_safe <- function(val, rows = FALSE) {
  if (is.null(val)) return(TRUE)
  if (is.function(val) || is.environment(val) || is.call(val) || is.name(val) || is.expression(val)) {
    return(FALSE)
  }
  if (inherits(val, "externalptr") || inherits(val, "ggplot") || inherits(val, "mori_media") || inherits(val, "mori_plot")) {
    return(FALSE)
  }
  if (is.data.frame(val)) {
    return(all(vapply(val, function(col) {
      if (!rows && is.numeric(col) && any(is.infinite(col) | is.nan(col))) {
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
    return(all(vapply(val, function(item) .mori_is_json_safe(item), logical(1))))
  }
  FALSE
}

.mori_export_value <- function(name) {
  if (!exists(name, envir = .mori_ns, inherits = FALSE)) {
    return(list(status = "failed", name = "TransferError", message = paste0(name, " is not bound in r"), traceback = paste0("TransferError: ", name, " is not bound in r"), line = NULL))
  }
  val <- get(name, envir = .mori_ns, inherits = FALSE)
  .mori_interruptible(.mori_encode_value(name, val))
}

.mori_encode_value <- function(name, val) {
  if (!.mori_is_json_safe(val, rows = TRUE)) {
    msg <- sprintf("Cannot serialize %s (%s) across engines", name, class(val)[1])
    return(list(status = "failed", name = "TransferError", message = msg, traceback = paste0("TransferError: ", msg), line = NULL))
  }
  is_df <- is.data.frame(val)
  numeric <- NULL
  encoded <- if (is_df) {
    df <- .mori_normalize_df(val)
    endless <- vapply(df, function(col) {
      is.numeric(col) && any(is.infinite(col) | is.nan(col))
    }, logical(1))
    numeric <- as.list(names(df)[endless])
    # Such a column spells those numbers as text, which the host reads back.
    if (any(endless)) {
      df[endless] <- lapply(df[endless], function(col) lapply(col, .mori_cell))
    }
    jsonlite::toJSON(df, dataframe = "rows", auto_unbox = TRUE, na = "null", null = "null", digits = .mori_digits)
  } else {
    jsonlite::toJSON(.mori_normalize(val), auto_unbox = TRUE, na = "null", null = "null", digits = .mori_digits)
  }
  list(status = "succeeded", json = as.character(encoded), isDataFrame = is_df, numeric = numeric, variables = list())
}

.mori_load_value <- function(name, text) {
  val <- .mori_interruptible(tryCatch(
    jsonlite::fromJSON(text, simplifyDataFrame = TRUE, simplifyVector = TRUE),
    error = function(e) structure(list(message = conditionMessage(e)), class = "mori_load_err")
  ))
  if (.mori_is_stopped(val)) {
    return(val)
  }
  if (inherits(val, "mori_load_err")) {
    msg <- paste0("Failed to decode JSON for ", name, ": ", val$message)
    return(list(status = "failed", name = "TransferError", message = msg, traceback = msg, line = NULL))
  }
  described <- .mori_interruptible(.mori_describe(name, val))
  if (.mori_is_stopped(described)) {
    return(described)
  }
  bind <- list()
  bind[name] <- list(val)
  list(status = "succeeded", output = NULL, variables = list(described), bind = bind)
}

.mori_run_cell <- function(req) {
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

  base_svg_file <- NULL
  base_dev <- NULL
  cleaned <- FALSE

  cleanup <- function() {
    if (cleaned) {
      return(invisible(NULL))
    }
    cleaned <<- TRUE
    .mori_unsink()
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

  # Open a passive svglite device to catch base R graphics calls if svglite is installed.
  if (isTRUE(.mori_has_svglite)) {
    base_svg_file <- tempfile(fileext = ".svg")
    svglite::svglite(base_svg_file, width = .mori_default_width, height = .mori_default_height, bg = "transparent", standalone = TRUE)
    base_dev <- grDevices::dev.cur()
  }

  last_val <- NULL
  last_vis <- FALSE
  err_info <- NULL
  # The line of the cell's top-level statement that is running. A function defined in
  # another cell carries source lines of that cell, so errors report this line instead.
  current <- NULL

  failure <- function(e) {
    msg <- paste(conditionMessage(e), collapse = "\n")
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

  evaluated <- .mori_interruptible(tryCatch(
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
    error = function(e) {
      if (is.null(err_info)) {
        err_info <<- failure(e)
      }
    }
  ))

  # Close sinks and the base graphics device before reading what it drew.
  cleanup()

  # Track mutations to existing namespace bindings (used by scratch execute).
  updated <- list()
  for (nm in track) {
    if (exists(nm, envir = env, inherits = FALSE)) {
      new_val <- get(nm, envir = env, inherits = FALSE)
      if (!identical(new_val, snapshots[[nm]])) {
        assign(nm, new_val, envir = .mori_ns)
        described <- .mori_interruptible(.mori_describe(nm, new_val))
        if (.mori_is_stopped(described)) {
          # The host sends no further signal, so the rest is reported as it is.
          evaluated <- described
          described <- list(name = nm, type = class(new_val)[1], preview = "")
        }
        updated[[length(updated) + 1L]] <- described
      }
    }
  }

  if (.mori_is_stopped(evaluated)) {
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

  # The values are described and shown before `.mori_reply` binds any of them, so an
  # interrupt leaves the namespace as it was.
  values <- list()
  for (nm in outputs) {
    if (exists(nm, envir = env, inherits = FALSE)) {
      values[nm] <- list(get(nm, envir = env, inherits = FALSE))
    } else if (exists(nm, envir = globalenv(), inherits = FALSE)) {
      # A top-level `<<-` assigns past the cell's environment into the global one.
      values[nm] <- list(get(nm, envir = globalenv(), inherits = FALSE))
      rm(list = nm, envir = globalenv())
    }
  }
  presented <- .mori_interruptible(tryCatch(
    list(
      variables = unname(Map(.mori_describe, names(values), values)),
      shown = .mori_present(last_val, last_vis, base_svg_file)
    ),
    error = function(e) {
      list(shown = .mori_failed(class(e)[1], paste(conditionMessage(e), collapse = "\n")))
    }
  ))
  .mori_unsink()

  if (.mori_is_stopped(presented)) {
    return(list(status = "cancelled", updated = updated))
  }
  if (!is.null(presented$shown$status)) {
    return(c(presented$shown, list(updated = updated)))
  }
  c(
    list(status = "succeeded"),
    presented$shown,
    list(variables = presented$variables, updated = updated, bind = values)
  )
}

.mori_failed <- function(name, message) {
  list(
    status = "failed",
    name = name,
    message = message,
    traceback = paste0(name, ": ", message),
    line = NULL
  )
}

# What a cell shows of its last value: media, an SVG, a table, or a failed status.
#
# `drawn` is the file that base graphics drew to, or NULL.
.mori_present <- function(last_val, last_vis, drawn) {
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
        return(.mori_failed("PlotError", rendered$message))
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
        return(.mori_failed("PlotError", rendered$message))
      }
      if (!is.null(rendered)) {
        output_svg <- rendered$svg
        output_alt <- rendered$alt
      }
    } else if (is.data.frame(last_val)) {
      output_table <- .mori_frame(last_val)
    } else if (is.atomic(last_val) && length(last_val) == 1L && is.null(attributes(last_val))) {
      # One plain value reads as itself, as other engines show it, without `[1]`.
      output_media <- list(mimetype = "text/plain", data = if (is.na(last_val)) "NA" else format(last_val))
    } else {
      printed <- paste(utils::capture.output(print(last_val)), collapse = "\n")
      if (nzchar(printed)) {
        output_media <- list(mimetype = "text/plain", data = printed)
      }
    }
  } else if (!is.null(drawn) && file.exists(drawn) && file.info(drawn)$size > 0) {
    output_svg <- paste(readLines(drawn, warn = FALSE), collapse = "\n")
  }

  list(output = output_media, svg = output_svg, alt = output_alt, table = output_table)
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

# Answers one request, and whether the host may send another.
.mori_step <- function() {
  line <- readLines(.mori_commands, n = 1L, warn = FALSE)
  if (length(line) == 0L) {
    return(FALSE)
  }
  req <- tryCatch(
    jsonlite::fromJSON(line, simplifyVector = TRUE),
    error = function(e) {
      list(kind = "unreadable", id = .mori_extract_id(line), message = conditionMessage(e))
    }
  )
  kind <- req$kind

  if (identical(kind, "sync")) {
    # `Sys.sleep` checks for an interrupt, which nothing here has to unwind.
    tryCatch(allowInterrupts(Sys.sleep(0)), interrupt = function(e) NULL)
    .mori_send(list(kind = "synced"))
    return(TRUE)
  }

  if (identical(kind, "forget")) {
    nms <- as.character(req$names %||% character())
    existing <- nms[vapply(nms, exists, logical(1), envir = .mori_ns, inherits = FALSE)]
    if (length(existing) > 0L) {
      rm(list = existing, envir = .mori_ns)
    }
    return(TRUE)
  }

  if (identical(kind, "assign")) {
    val <- tryCatch(
      jsonlite::fromJSON(req$text, simplifyDataFrame = TRUE, simplifyVector = TRUE),
      error = function(e) NULL
    )
    if (!is.null(val) || identical(trimws(req$text), "null")) {
      assign(req$name, val, envir = .mori_ns)
    }
    return(TRUE)
  }

  if (is.null(req$id)) {
    return(TRUE)
  }

  # Every request with an id is answered, also when R fails over what a cell left behind.
  reply <- tryCatch(
    if (identical(kind, "run")) {
      .mori_run_cell(req)
    } else if (identical(kind, "load")) {
      .mori_load_value(req$name, req$text)
    } else if (identical(kind, "export") || identical(kind, "read")) {
      .mori_export_value(req$name)
    } else {
      .mori_failed("Error", req$message %||% paste0("Unknown request kind: ", kind))
    },
    error = function(e) {
      .mori_failed(class(e)[1], paste(conditionMessage(e), collapse = "\n"))
    }
  )

  .mori_reply(req$id, reply)
  TRUE
}

.mori_main <- function() {
  .mori_send(list(
    kind = "ready",
    version = paste0("R ", R.version$major, ".", R.version$minor)
  ))
  while (.mori_step()) {}
}

suspendInterrupts(.mori_main())

try(close(.mori_ctrl), silent = TRUE)
try(close(.mori_commands), silent = TRUE)
