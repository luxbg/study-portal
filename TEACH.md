# How lessons are made

One continuous video per session: a natural teacher writing on a board. No story characters, no fixed template, no length target; time follows difficulty. Everything visual, the timing and the voice come from code. Claude makes one streamed call (`sonnet`, medium effort, web search only) and writes a compact script. The script is the board's own language: `lib/script.mjs` compiles it to lesson JSON, and the board at any moment is computed from that JSON by `public/replay.js`.

Coverage is checked by code, not trusted: `ITEM` lines list what the lecture says, `COVERS` lines say which scene teaches it. An item or a page with content that no playable scene has triggers one `cover` call; what is still missing after it shows as a warning on the chapter.

Last, a separate `check` call proofreads the script: it redoes every example and rewrites a wrong scene. It lowers mistakes; it cannot promise none.

Other tools come in through `bin/study.mjs` (`skill/study-portal/SKILL.md` tells them to).

The order for a hard topic: the problem, the idea in plain words, a tiny case with easy numbers, then names and formulas, then the course's own example, then a pause to try one. The rules are in `prompts/lesson.md`, the research behind them in `prompts/teaching-sources.md`.

Reading files: text comes from the file itself, plus on-device Apple Vision text recognition for pages with little text. Claude also gets a picture of every page, four to a sheet, at most 50 sheets a call.

## Script format
`prompts/lesson.md` defines it:
- PART = one chapter of the video, SCENE = one full board. A board holds up to 10 items which accumulate; the next SCENE wipes it.
- A line `RIGHT` between items: the items after it go to the right-hand column.
- `work w:` lines written by hand. Each following line `- seg ~ seg ~ seg` is one written line, `~` cuts it into pieces that are written separately. A segment is text with optional `$tex$`.
- `bar b:` then one line per bar: `- label | A 0 0.5 | B 0.5 0.8 | C 0.8 1`: a horizontal bar cut into named pieces from..to (numbers).
- Cues: `{w.2}` writes line 2 (all its pieces, one after another), `{w.2.1}` only piece 1. `{b.2}` / `{b.2.1}` the same for bars. `{*x}` underline, `{!x}` circle by hand, `{+x}` right, `{-x}` wrong. All accept `.2` and `.2.1`.
- `{>x}` points (mark tone `point`, lasts until the next step). `PAUSE` after a SAY: `pause: true` on the step, two seconds of silence. SAY text is cut into steps of a sentence or two with a short rest after each.
- `TRY question` after a SAY: the video pauses so the student can try. The solution is written in the SAY lines after it.

- `ITEM c1 | 1:3 | text`, `NOTHING 1:1 | why` before the first PART; `COVERS c1 c2` inside a SCENE.

## Lesson JSON
- scene.layout: `"board"` for new lessons (`single`/`split` stay valid for old ones). Items have slot `main` or `side`; side exists only if something is after RIGHT. 1-10 items.
- `{id, type:"work", slot, lines:[["seg","seg"],["seg"]]}`; targets `w/2` (line) and `w/2s1` (piece).
- `{id, type:"bar", slot, rows:[{label, segs:[{label, from, to}]}]}`; targets `b/2` and `b/2s1`.
- `show` on pieces works by the existing gating rule: a piece that is never cued by itself appears with its line; a line never cued appears where it is first pointed at, else with its next cued neighbour. Backend emits the target exactly as cued: `{w.2}` -> show `w/2` when none of its pieces is cued alone anywhere in the scene; otherwise show each not-separately-cued piece plus `w/2`. The player must hide a piece while either its line or itself is gated and unshown.
- mark tones: `focus`, `box`, `good`, `bad`, `point`.
- `ask: {kind:"try", question, options:[], why:"", exam:false, answerFromSource:false}`; `why` may be empty only for `try`.
- Parts stay the streaming unit: `parts/<id>.json`, `version:"quick"`. The player joins them.
- `at` of a cue = `spokenAt(say, wordIndex)` from `public/replay.js`; captions use the same function, so voice, board and captions agree.

## Player
- Watching = all parts of the chosen version of the session joined into ONE timeline, in order. Parts that become ready while watching are appended live (total time grows, playback position does not move). No end card between chapters. If playback reaches the end while more is being made: a quiet "The next chapter is being made" and it carries on by itself.
- URL `#/s/<id>/watch/<partId>` = open at that chapter (saved position inside it if there is one).
- Timeline like YouTube: one segment per chapter with small gaps, hover shows chapter title and time, exact seeking inside a step (not only step starts). Chapter name beside the clock opens the chapter list; list and "next chapter" button (Shift+Right) jump. Left/Right arrows keep stepping.
- Captions: on by default, toggle remembered. One or two lines at a time (chunks of up to about 14 words, cut at punctuation when possible), current word highlighted, timed with `spokenAt`.
- Board (layout `board`): content starts top left and accumulates; everything keeps its place from the start (hidden items reserve space, nothing jumps). `work`, headings and short text use a handwriting font from macOS (Noteworthy) with a sans fallback. Writing effect: each newly shown piece is revealed left to right at writing speed (about 40 ms a character, 250-2200 ms) with a small pen tip at the edge. Several pieces shown together write one after another. Tables, bars, graphs, plots draw in too. Underline and circle are drawn by hand (svg stroke), after the writing. Respect prefers-reduced-motion. Seeking shows the finished state at once.
- TRY: playback stops, a small panel with the question, "Show me" (continue) as the main button. Space, Enter or Right arrow also continue. It must not cover the board's written lines.

## Session page
One card for the lesson: Watch/Continue, length, chapters listed under it (click = start there), usage line. No Quick/Full tabs, no "make this part". Old sessions: `quick` parts are the lesson; if ready `full` parts exist, a small second entry "Longer version (older)" plays those joined. Never-made full parts are not shown.
