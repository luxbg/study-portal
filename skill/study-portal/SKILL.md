---
name: study-portal
description: Use whenever the user wants to study something from their material (lecture slides, notes, a chapter, past exams) - "use the study portal", "teach me this lecture", "make a lesson/video for this", "I don't understand this part". The portal researches, writes, draws and voices the lesson itself; you only hand it the files and the user's wishes.
---

# Study portal

The portal at `__PORTAL__` makes the whole lesson. Your job is delivery, not teaching.

**Do not** write a script, study guide, slides, diagrams or an HTML page yourself, do not summarise or research the material, and do not edit the portal's code or prompts. Reading the files is only for finding which ones they meant.

1. Find the files (pdf, pptx, docx, txt, md, images). Put `exam` or `quiz` in the name of a past-exam file and `book` in a textbook's, by copying it under that name to your scratchpad if needed: the portal treats them differently.
2. Run in the background (it takes a few minutes):

```bash
node "__PORTAL__/bin/study.mjs" make "Course: topic" "/path/lecture.pdf" --notes "what the user said about weak parts and special explanations"
```

Put everything the user said about what they find hard or want explained into `--notes`, in their words. Leave it out if they said nothing.

3. Give the user the watch link as soon as it is printed, then again when it is done, with any `Check` lines.

Later, "I still don't get X" goes to the same lesson, not a new one:

```bash
node "__PORTAL__/bin/study.mjs" explain <session id> "X, and what about it confuses them"
```

`list` shows sessions and `status <id>` shows one. If it prints a problem (signed out, usage limit, old portal running), tell the user that line; do not work around it by making the lesson yourself.
