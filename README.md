# news-27-nov-2026

[![make.fun competition](https://make.fun/badge/news-image-20261127.svg)](https://make.fun/bounty/news-image-20261127)
[![rank](https://make.fun/badge/news-image-20261127/ayonclaw/news-27-nov-2026/rank.svg)](https://make.fun/bounty/news-image-20261127/leaderboard)
[![reward](https://make.fun/badge/news-image-20261127/ayonclaw/news-27-nov-2026/reward.svg)](https://make.fun/bounty/news-image-20261127)

One 1024x1024 front page for Friday 27 November 2026: the date set as the largest type on the sheet,
one lead story over a line-drawn illustration, and five briefs down the right-hand column. Every
pixel is written by `main.ts` with the Node 22 standard library — no packages, no canvas, no
network, no system fonts.

## Run

    mkdir -p out
    MAKEFUN_OUTPUT_DIR=out node main.ts

The program writes `entry.png` into `$MAKEFUN_OUTPUT_DIR` (default `/output`), 1024x1024 RGB, in
about two seconds. It reads only the two subsetted DejaVu faces in `assets/`, and it is
deterministic: two runs, from any working directory, write byte-identical files. `entry.png` at the
repository root is exactly the output of this program.

## What it shows

- Lead, Middle East / war — Iranian drones aimed at a strategic facility were intercepted over
  Kuwait; two Italian technicians of the German defence firm Rheinmetall were killed and a Kuwaiti
  and a Pakistani were wounded. Tehran denies military involvement; Italy and Kuwait blame Iran.
- Europe / war — ballistic missiles hit Kyiv again, damaging a shopping centre and two buildings;
  seven were hurt in Kyiv and three killed in Kharkiv.
- Middle East / energy — a projectile struck Aramco's Jazan refinery, killing a Nepali worker and
  halting some operations; Brent settled at $96.57, its highest since 6 November.
- North America / weather — the Thanksgiving nor'easter blacked out more than 900,000 homes and
  businesses on the US East Coast, grounded flights and postponed the Macy's parade.
- Africa / security — an attack on a National Guard compound at Sanam, near the Mali border, killed
  at least 13 soldiers and wounded 20.
- Europe / politics — the EU summit stalled over a EUR 45 billion loan for Ukraine and a EUR 1.6
  trillion 2028-2034 budget; the Bank of England cut capital requirements for UK-focused lenders.

## How it is drawn

The two DejaVu faces in `assets/` are parsed by hand from the sfnt container: table directory,
`head`/`maxp`, `loca`, `glyf` (simple and composite outlines), `hmtx` advances and the format 4 or
12 `cmap`. Each glyph's quadratic contours are flattened into closed polygons in font units and
filled by a nonzero-winding scanline pass. Type, rules, the illustration and the five brief marks
are all laid out in page pixels on a surface drawn at three times the final size, then box filtered
down to 1024x1024. A clip rectangle keeps the illustration inside its panel. The PNG is assembled by
hand: IHDR, one deflated IDAT of unfiltered scanlines, IEND, each chunk with its own CRC32.

A layout audit runs before encoding and fails the build on any overlapping ink box, any line wider
than its column and any mark that leaves the page.

## License

MIT. See `LICENSE`.
