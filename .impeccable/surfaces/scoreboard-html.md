---
version: 1
slug: "scoreboard-html"
primary_target: "scoreboard.html"
related_targets: ["scoreboard.css","scoreboard.js"]
---

# Scoreboard surface brief

Scope: scoreboard.html (+ scoreboard.css, scoreboard.js). Mode: experience (live display, 1920x1080, gym projector, read from 10m+).
Audience/job: spectators read score, clock, period at a glance; students see their submitted prevention slogans land on the pitch.
Constraints: center grass futsal pitch stays exactly as it was (user, 2026-12-02). Goal and full-time moments render inside the pitch area, never full-screen. Timer must be the most prominent element; period (전반/휴식/후반/종료) always visible. Data ids and sync logic unchanged.
Build path: code-led (no image generation).

## Direction contract

THESIS: The whole scoreboard is the coach's classroom chalkboard; the pitch is pinned to it and students' slogans arrive as sticky notes. Refuses the dark-navy neon broadcast bug with glass panels.
OWN-WORLD: Board green #1f3b33 inside a wooden frame, chalk white #f4f1e8, two team chalks (blue #7cc6ff, orange #ff9a3d), sticky-note lemon #ffe45c with red magnet pins. Black Han Sans for numbers and names, Gaegu handwriting for annotations. No glow, no glass; depth only by notes overlapping.
STORY: Spectators read score and clock first, then who scored; students watch their note get "passed" onto the pitch and stay there, so the pitch fills with notes as the match goes on.
FIRST VIEWPORT: Top third: team names left/right in team chalk, scores 170px, center a chalk-white timer plate (130px numerals) under a 전반·휴식·후반 period rail with the live period boxed. Middle: attendance-book rosters (left/right, 300px) flank the unchanged grass pitch carrying sticky notes and the QR. Under the pitch: possession bar and a chalk timeline with the "now" dot and goal ticks.
FORM: classroom chalkboard + sticky notes, position 3 on the ordered list. seed:0f7cf58ffe67d34b
Signature interaction: new slogan = chalk ball rolls from the QR along a dashed trail and the note slaps onto the pitch; goal = "골!" written in chalk strokes on a slate inside the pitch, score circled, scorer row filled.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
