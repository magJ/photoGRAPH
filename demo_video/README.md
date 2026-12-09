# Demo video

The demo video is built by a script, so it can be re-made whenever the app, the data or the wording changes.

```bash
npm run video
```

This writes `demo_video/out/photoGRAPH-demo.mp4` (about 2 minutes) and `photoGRAPH-demo.srt` captions. It needs Google Chrome, ffmpeg (with libx265, or libsvtav1 for AV1), and `OPENROUTER_API_KEY` in `.env` for the voice. A full run takes about 20 minutes, most of it the encode.

| | |
|---|---|
| Video | 3840x2160, 30 fps (`output.fps` in storyboard.ts; 60 works but doubles the time), HEVC (x265, 10-bit 4:2:0, CRF 18), or AV1 with `--codec av1` (SVT-AV1, CRF 24, screen-content mode) |
| Colour | BT.709 primaries and matrix, limited range, transfer labelled sRGB (`colorTransfer` in storyboard.ts) |
| Audio | AAC, 48 kHz, 192 kb/s; narration normalised to -16 LUFS |

## What it does

1. **Voice.** Each scene's narration is sent to a text-to-speech model on OpenRouter (Gemini 3.8 Flash TTS, voice Zephyr, with a written style direction). Clips are cached in `demo_video/.cache/voice`, so only lines you change are paid for again; the whole script costs a few cents. Gemini reads a line a little differently each time: to get a fresh read of one line, set `take: 2` (3, 4…) on that scene.
2. **Record.** The web UI is rebuilt and a read-only copy of the app is started on its own port. Headless Chrome then drives the real app scene by scene, with a visible pointer. Each scene lasts as long as its narration, so picture and voice stay in step.
   Recording isn't real time: the page's clock (timers, animation frames, CSS transitions) is paused and moved forward one frame at a time, and each frame is a lossless PNG screenshot at 4K. So the frame rate is exact however slow the screenshots are, and the PNGs are piped into a lossless file (`.cache/capture.mkv`) rather than stored one by one. Because of this, scenes must wait with `s.waitFor()` / `s.wait()`, not Playwright's own `locator.waitFor()` or `page.waitForTimeout()`, which would wait on a clock that isn't moving.
3. **Assemble.** ffmpeg converts the frames to video colour, encodes them, mixes the narration, evens out the loudness, and writes the MP4.

## Changing it

Everything you would want to edit is in [`storyboard.ts`](storyboard.ts): the narration, what happens on screen during each line, the library shown, the voice and its style direction, and the title and end cards. Screen actions wait for phrases in the narration with `s.when("…")`, so if you reword a line, keep those phrases or update them (the run stops and says so if a phrase is missing). Scenes don't name photos or people; those come from the running app, so the same storyboard works after the data changes or with another library.

| | |
|---|---|
| `npm run video -- --draft` | free macOS voice, 1080p at 30 fps and a fast H.264 encode, for checking timing before paying for speech |
| `npm run video -- --codec av1` | AV1 instead of HEVC (smaller; iPhones before the 15 Pro can't play it) |
| `npm run video -- --phone` | also write `…-phone.mp4`, a 1080p HEVC copy under 28 MB for sending to a phone |
| `npm run video -- --scenes how,cypher` | record only those scenes (earlier ones run off camera to set up the app) |
| `npm run video -- --lib album1` | another library |
| `npm run video -- --voice Kore` | another voice; `--model <id>` for another text-to-speech model (set `format` in storyboard.ts to `mp3` for non-Gemini models) |
| `npm run video -- --snapshot` | record from a private copy of the store, for when a rebuild might run meanwhile (the store page then shows the copy's path) |
| `npm run video -- --url http://localhost:8787` | record an app that is already running instead of starting one |
| `npm run video -- --keep-capture` | keep the lossless capture, so `--mix-only` can re-encode (another codec, music) without re-recording |

Drafts and partial runs are written to their own files (`…-draft.mp4`, `…-part.mp4`) and never replace the finished video.

## Music

Music is off by default. `npm run video:music` asks a music model (Lyria) for an instrumental bed from the prompt in `storyboard.ts` and saves it as `demo_video/music.opus`; any audio file of your own works too. Then:

```bash
npm run video -- --music                     # or set music.use in storyboard.ts
npm run video -- --mix-only --music --out demo_video/out/photoGRAPH-demo-music.mp4   # re-mix the last recording (needs --keep-capture)
```

## If something goes wrong

A scene that can't find what it wants to click stops the run and saves a screenshot of the page to `demo_video/.cache/failed.png`. Selectors in `storyboard.ts` are ordinary Playwright selectors against the app's own class names.
