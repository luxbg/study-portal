# Study Portal

Drop in your lecture PDFs and get a lesson that teaches them: a narrated video on a whiteboard, written live while a voice explains, with chapters and captions.

It runs on your own Mac and uses **your own Claude Code** account to write the lessons. Nothing is hosted: no sign-up and no API key.

![A lesson playing: a whiteboard with a drawing, notes and captions](docs/lesson.jpg)

## What it does

- **Reads** PDF, PowerPoint, Word, images and text, including diagrams and scanned pages.
- **Researches first**, so a thin or confusing slide is still explained from the ground up.
- **Leaves nothing out.** The writer lists everything the lecture says; code checks that it is all taught and asks again for what is missing.
- **Proofreads itself.** A second pass redoes every example and fixes wrong boards. It can still miss things.
- **Listens to you.** Say where you are weak, and ask for any part again.
- **Teaches** in a fixed order that makes hard things easy to follow: the problem, the idea in plain words, a tiny example, and only then the terms and formulas. The rules come from [research on teaching](prompts/teaching-sources.md).
- **Writes on the board as it talks.** Formulas grow piece by piece, and whatever is being explained lights up.
- **Shows the thing itself.** Pixel grids with real shades and colours, simple drawings and trees, built up as it talks.
- **Lets you try.** It pauses before a second example. Skip it if you want.
- **Fills gaps from your textbook.** Put "book" or "reference" in a file's name and it is only used to explain what the slides leave unclear.
- **Uses your past exams.** Put "exam" or "quiz" in a file's name and its questions are asked in the lesson.
- **Plays like YouTube:** chapters, speed, captions, keyboard shortcuts. Lessons are saved and can be watched again.

## Install

You need a Mac, [Claude Code](https://claude.com/claude-code) with a Claude plan that includes it, and [Homebrew](https://brew.sh).

```bash
brew install node uv ffmpeg
```

```bash
git clone https://github.com/luxbg/study-portal.git
```

Then double-click `start.command` in the `study-portal` folder. The first start downloads the voice (about 350 MB) and takes a few minutes. After that the portal opens at http://localhost:4600.

If macOS refuses to open the file, run `bash start.command` in that folder instead. Text recognition for scanned pages needs Apple's command line tools (`xcode-select --install`).

## Connect Claude Code

The portal runs the `claude` command on your computer, signed in as you. If it is not connected yet, the home page tells you what to do. By hand:

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

```bash
claude auth login
```

Press **Check again** on the home page, and it should say "Connected to Claude Code".

The portal shows an estimate for every lesson.

## Use

1. Create a session and drop in your files.
2. Press **Start**. The first chapter is usually ready in under a minute.
3. Press **Watch**.

To see a small lesson without using Claude, run `npm run demo` and restart the portal.

| Key | Action |
|---|---|
| Space | Play or pause |
| Left / Right | Previous or next step |
| Shift + Right | Next chapter |
| C | Captions |
| F | Full screen |

## From Claude Code

Let any Claude Code session use the portal instead of writing study material itself:

```bash
node bin/study.mjs install-skill
```

Then say "use the study portal for this lecture, I'm weak at X". Or run it yourself:

```bash
node bin/study.mjs make "Multimedia: compression" lecture.pdf --notes "I never get LZW decoding"
```

`explain <session id> "what is unclear"` adds a chapter on that to the same lesson.

## Your files

Your files, lessons and recordings stay in `data/` on your computer, and git ignores that folder. The voice and the text recognition run locally. To write a lesson, the text and page pictures are sent to Claude through your own Claude Code account.

## Good to know

- **Lessons can contain mistakes.** A second pass checks the examples, but it can miss things. The player shows the source pages, so look there when something seems off.
- Mac only. The voice speaks English.
- Above about 200 pages at once, Claude gets the text of the remaining pages but not their pictures.

## Development

```bash
npm test
```

Node without npm packages, plain JavaScript in the browser, Python for reading files and for the voice. [TEACH.md](TEACH.md) explains how a lesson is made, and [prompts/lesson.md](prompts/lesson.md) is what Claude is told.

Built with [Kokoro](https://github.com/thewh1teagle/kokoro-onnx) for the voice, [KaTeX](https://katex.org) for formulas and [PyMuPDF](https://pymupdf.readthedocs.io) for PDFs.

## License

[MIT](LICENSE) for the code in this repository.

Setup also downloads parts with their own licenses, and those still apply to them. If you share or host a version that includes them, check these first:

- [PyMuPDF](https://pymupdf.readthedocs.io) and its companion packages, which read PDFs: AGPL-3.0, or a commercial license from Artifex.
- [phonemizer](https://github.com/bootphon/phonemizer) and [eSpeak NG](https://github.com/espeak-ng/espeak-ng), which the voice uses for pronunciation: GPL-3.0 or later.

KaTeX is included under its own [MIT license](public/vendor/katex/LICENSE).
