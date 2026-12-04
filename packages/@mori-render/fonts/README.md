# Fonts

resvg draws the text of SVG outputs with these faces, so an SVG renders the same on every machine. They are Inter 4.1 and JetBrains Mono 2.304, subset to Latin, Greek, punctuation, arrows, math and box drawing with fonttools:

```sh
pyftsubset <font>.ttf --unicodes="U+0000-024F,U+02B0-02FF,U+0300-036F,U+0370-03FF,U+2000-206F,U+2070-209F,U+20A0-20CF,U+2100-214F,U+2150-218F,U+2190-21FF,U+2200-22FF,U+2300-23FF,U+2500-257F,U+25A0-25FF,U+2713-2717" \
  --layout-features='kern,liga,calt,ccmp,locl,mark,mkmk,tnum,case,frac,sups,subs' --no-hinting --desubroutinize
```

Both are licensed under the SIL Open Font License 1.1, in `LICENSE-Inter.txt` and `LICENSE-JetBrainsMono.txt`.
