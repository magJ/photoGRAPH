# Demo video

The demo video is built by a script, so it can be re-made whenever the app, the data or the wording changes.

```bash
npm run video
```

This writes `video/out/photoGRAPH-demo.mp4` (1920x1080, about 2 minutes) and `photoGRAPH-demo.srt` captions. It needs Google Chrome, ffmpeg, and `OPENROUTER_API_KEY` in `.env` for the voice.

## What it does

1. **Voice.** Each scene's narration is sent to a text-to-speech model on OpenRouter (Gemini 3.8 Flash TTS, voice Zephyr, with a written style direction). Clips are cached in `video/.cache/voice`, so only lines you change are paid for again; the whole script costs a few cents. Gemini reads a line a little differently each time: to get a fresh read of one line, set `take: 2` (3, 4…) on that scene.
2. **Record.** The web UI is rebuilt and a read-only copy of the app is started on its own port. Headless Chrome then drives the real app scene by scene, with a visible pointer, while every frame is captured. Each scene lasts as long as its narration, so picture and voice stay in step.
3. **Assemble.** ffmpeg joins the frames and the narration, evens out the loudness, and writes the MP4.

## Changing it

Everything you would want to edit is in [`storyboard.ts`](storyboard.ts): the narration, what happens on screen during each line, the library shown, the voice and its style direction, and the title and end cards. Screen actions wait for phrases in the narration with `s.when("…")`, so if you reword a line, keep those phrases or update them (the run stops and says so if a phrase is missing). Scenes don't name photos or people; those come from the running app, so the same storyboard works after the data changes or with another library.

| | |
|---|---|
| `npm run video -- --draft` | free macOS voice and a fast encode, for checking timing before paying for speech |
| `npm run video -- --scenes how,cypher` | record only those scenes (earlier ones run off camera to set up the app) |
| `npm run video -- --lib album1` | another library |
| `npm run video -- --voice Kore` | another voice; `--model <id>` for another text-to-speech model (set `format` in storyboard.ts to `mp3` for non-Gemini models) |
| `npm run video -- --snapshot` | record from a private copy of the store, for when a rebuild might run meanwhile (the store page then shows the copy's path) |
| `npm run video -- --url http://localhost:8787` | record an app that is already running instead of starting one |
| `npm run video -- --keep-frames` | keep the captured frames, so `--mix-only` can re-encode without re-recording |

Drafts and partial runs are written to their own files (`…-draft.mp4`, `…-part.mp4`) and never replace the finished video.

## Music

Music is off by default. `npm run video:music` asks a music model (Lyria) for an instrumental bed from the prompt in `storyboard.ts` and saves it as `video/music.mp3`; any audio file of your own works too. Then:

```bash
npm run video -- --music                     # or set music.use in storyboard.ts
npm run video -- --mix-only --music --out video/out/photoGRAPH-demo-music.mp4   # re-mix the last recording (needs --keep-frames)
```

## If something goes wrong

A scene that can't find what it wants to click stops the run and saves a screenshot of the page to `video/.cache/failed.png`. Selectors in `storyboard.ts` are ordinary Playwright selectors against the app's own class names.
