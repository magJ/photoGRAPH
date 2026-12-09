/**
 * The demo video, scene by scene. This is the file to edit.
 *
 * Each scene has the narration (`say`) and what happens on screen while it is spoken (`run`).
 * A scene lasts as long as its narration (plus `tail`), or longer if `run` takes longer, so the
 * picture and the voice can't drift apart: change a line, re-run `npm run video`, and everything re-times.
 *
 * In `run`, `s` is the stage (see lib/stage.ts): s.click(), s.type(), s.scroll(), s.zoom(), s.note(), s.card(),
 * and s.when("a phrase") to wait until the narration reaches those words.
 * Wait for things with s.waitFor(), not Playwright's locator.waitFor(): while recording, the page's clock only
 * moves as frames are captured (see lib/recorder.ts).
 * Nothing here names a photo or a person directly; those come from the app (`c`), so the same
 * storyboard works when the data changes or when you pick another library.
 */
import type { LibraryInfo, Stage } from "./lib/stage.js";

export const config = {
  /** which library to show (id from /api/libraries) */
  library: "kalboz",
  /** CSS size of the browser window; it is rendered at whatever scale gives the output size (1440x810 x 2.667 = 3840x2160) */
  viewport: { width: 1440, height: 810 },
  /**
   * The finished video. codec: "hevc" (x265, 10-bit; plays on any recent Apple device and in browsers) or
   * "av1" (SVT-AV1, 10-bit; smaller, but iPhones before the 15 Pro can't play it). Override with --codec.
   * crf: lower is better quality and a bigger file.
   */
  output: { width: 3840, height: 2160, fps: 30, codec: "hevc" as "hevc" | "av1", crf: { hevc: 18, av1: 24 } },
  /** --draft: smaller and quicker, for checking timing */
  draft: { width: 1920, height: 1080, fps: 30 },
  /**
   * How players should read the colours. The app is drawn in sRGB, so "srgb" is the accurate label; Apple's players
   * show a "bt709" label noticeably lighter (washed out), while most browsers treat the two the same.
   */
  colorTransfer: "srgb" as "srgb" | "bt709",
  voice: {
    provider: "openrouter" as const,
    model: "google/gemini-3.8-flash-tts",
    voice: "Zephyr",
    /** how the lines are delivered; not spoken (models that don't take it ignore it) */
    instructions: "A warm, relaxed woman showing a friend an app she built. Conversational and lightly amused, natural pace, not an announcer.",
    /** Gemini returns wav or pcm only; ElevenLabs and most others return mp3 */
    format: "wav" as "wav" | "mp3",
    /** playback speed, for models that support it; leave undefined to not send it */
    speed: undefined as number | undefined,
    /** rough USD per character, for the cost estimate */
    usdPerChar: 0.00002,
    sayVoice: "Samantha",
  },
  /** spoken differently from how it's written (captions keep the written form) */
  pronounce: { "Neo4j": "Neo four jay", photoGRAPH: "Photo GRAPH" } as Record<string, string>,
  /**
   * Optional music bed under the voice. Off unless `use` is true or you pass --music; `npm run video:music`
   * generates the file from the prompt below, or drop in any audio file of your own. `lufs` is how loud the
   * bed sits (the voice is at -16; lower is quieter).
   */
  music: {
    use: false,
    file: "music.opus",
    lufs: -33,
    model: "google/lyria-3-pro-preview",
    prompt:
      "Instrumental only, no vocals, no lyrics. A calm, warm, modern background bed for a two-minute software product demo with a voiceover on top: " +
      "soft felt piano and gentle plucked synth arpeggios over a light ambient pad, subtle soft percussion, around 95 BPM, optimistic and unobtrusive, " +
      "steady energy with no big drops or dramatic builds, at least two minutes long, clean ending.",
  },
  repoUrl: "github.com/magJ/photoGRAPH",
};

/** Facts about the chosen library, fetched from the running app before recording. */
export interface Ctx {
  lib: LibraryInfo;
  /** the person the "present but not pictured" question asks about by default */
  person: string;
  /** their first name, for when the narration repeats it */
  first: string;
  /** the two people in the "how are they connected" question */
  pair: [string, string];
  /** a photo the app considers a good example (faces, place, trip) */
  demoPhoto: string | null;
  /** the library's plain-English example questions (answers to these are cached, so they need no API call) */
  askExamples: string[];
}

export interface Scene {
  id: string;
  say: string | ((c: Ctx) => string);
  run: (s: Stage, c: Ctx) => Promise<void>;
  /** seconds of picture before the voice starts (default 0.3) and after it ends (default 0.5) */
  lead?: number;
  /**
   * Some voices (Gemini) read a line differently each time. Each read is cached, so re-runs reuse it;
   * bump this number to get a fresh take of just this line.
   */
  take?: number;
  /** extra delivery direction for this line only, added to config.voice.instructions (e.g. how to say a name) */
  direction?: string;
  tail?: number;
}

/** how to say the product name: "photo" and "graph" as two words with a small gap (the pronounce entry above spells it that way too) */
const NAME = "Say the name as two separate words, photo and graph, with a short pause between them and a little stress on graph.";

const brand = (extra: string) => `
  <img class="logo" src="/brand/photoGRAPH-app-icon.svg" alt="">
  <div class="word">photo<b>GRAPH</b></div>
  ${extra}`;

export const scenes: Scene[] = [
  {
    id: "title",
    say: "photoGRAPH: a photo library that understands how your photos connect.",
    direction: NAME,
    lead: 0.8,
    tail: 0.3,
    async run(s) {
      // the card is already up when recording starts (see `opening` below)
      await s.at(1);
    },
  },
  {
    id: "library",
    say: "At first glance, it's an ordinary photo library. Give it a folder, and it reads every picture: when and where it was taken, what's in it, and whose faces those are.",
    async run(s) {
      await s.card(null, 700);
      await s.showPointer();
      // Months first, then every photo by day (a library with only a couple of years looks empty in Years)
      await s.moveTo(860, 460, 600);
      await s.scrollPage(260, 1800);
      await s.when("Give it a folder");
      await s.click(".tabs .tab >> text=All Photos", { settleMs: 500 });
      await s.moveTo(860, 460, 500);
      await s.scrollPage(900, 3400);
      await s.when("whose faces");
      await s.click(".sidebar .nav-item >> text=People & Pets");
    },
  },
  {
    id: "graph",
    say: "Then it stores what it finds as a graph, in Relate, the embedded graph database from Neo4j. Each photo is linked to the people in it, where it was taken, the event and trip it belongs to, and even the phone that took it.",
    async run(s, c) {
      await s.note("Relate", "people, places, events, trips and phones are nodes; each photo is linked to them");
      await s.when("Each photo");
      if (c.demoPhoto) {
        await s.page.evaluate((id) => window.dispatchEvent(new CustomEvent("pg:open-photo", { detail: id })), c.demoPhoto);
        await s.waitFor(".viewer .info .info-section");
        await s.wait(500);
        const sections = s.page.locator(".viewer .info .info-section");
        const n = await sections.count();
        // run the pointer down the side panel: place, event, people, device
        for (let i = 1; i < Math.min(n, 5); i++) {
          await s.hover(sections.nth(i), 650);
          await s.wait(1000);
        }
      }
      await s.at(1);
      await s.note(null);
    },
  },
  {
    id: "question",
    say: (c) => `So you can ask something like this: "show me photos that look like this one, from trips ${c.person} went on, including the ones ${c.first} isn't in."`,
    async run(s) {
      await s.page.evaluate(() => window.dispatchEvent(new Event("pg:close-photo")));
      await s.click(".sidebar .nav-item >> text=Search");
      await s.when("show me photos");
      await s.hover(".q-card >> nth=0");
      await s.when("from trips");
      await s.click(".q-card >> nth=0", { settleMs: 600 });
      await s.waitFor(".answer");
      await s.moveTo(980, 470, 700);
    },
  },
  {
    id: "how",
    say: (c) => `Relate answers that with one Cypher query. Click Show how, and you can watch the path it took: from ${c.first}, to the events ${c.first} was at, to the photos from those trips.`,
    tail: 0.6,
    async run(s) {
      await s.when("Click Show how");
      await s.click(".answer button >> text=Show how", { settleMs: 300 });
      await s.moveTo(1180, 520, 800);
      await s.at(1);
    },
  },
  {
    id: "cypher",
    say: "Here's the query. First it walks the graph to find the trips, counting ones where the person was only holding the camera. Then it runs a vector search over just those photos.",
    tail: 1.0,
    async run(s) {
      const code = ".answer .advanced pre.cypher >> nth=0";
      await s.click(".answer button >> text=Advanced", { settleMs: 400 });
      await s.locator(code).evaluate((el) => el.scrollIntoView({ block: "start", behavior: "smooth" }));
      await s.wait(700);
      await s.zoom(code, 1.3, 800);
      await s.when("First it walks");
      await s.note("Graph", "who was there: pictured, or behind the camera");
      await s.pointAtText(code, "UNION");
      await s.when("Then it runs");
      await s.note("Vector", "<code>SEARCH … VECTOR INDEX … WHERE p IN pool</code>");
      await s.pointAtText(code, "SEARCH p IN");
      await s.at(1);
    },
  },
  {
    id: "more",
    say: "Other questions use other parts of Relate. How are two people connected? That's a shortest path. Who appears with whom? A relationship the graph works out for itself. And who came on each trip, including whoever was behind the camera?",
    async run(s) {
      await s.note(null);
      await s.zoom(null, 1, 500);
      await s.top(400);
      // close the query panel so the next answers show their results first
      await s.click(".answer button >> text=Advanced", { settleMs: 200 });
      await s.goto("/search?question=how-connected", 600);
      if (await s.exists(".answer button >> text=Show how")) await s.click(".answer button >> text=Show how", { settleMs: 300 });
      await s.note("Shortest path", "<code>SHORTEST 1</code> between two people, through the photos they share");
      await s.moveTo(1150, 430, 700);
      await s.when("Who appears", -300);
      await s.goto("/search?question=social-graph", 500);
      await s.note("Derived relationship", "<code>APPEARS_WITH</code>, written by a Cypher query at build time");
      await s.moveTo(1080, 380, 800);
      await s.when("And who came", -500);
      await s.note(null);
      if (await s.exists(".answer button >> text=Hide")) await s.click(".answer button >> text=Hide", { settleMs: 200 });
      await s.goto("/search?question=trip-roster", 500);
      await s.note("Presence", "in a photo, or owner of the phone that took it");
      await s.moveTo(900, 470, 600);
      await s.scrollPage(300, 2600);
      await s.at(1);
      await s.note(null);
    },
  },
  {
    id: "search",
    // asking a new question needs a paid model call, so the line about it is only there when the library has a saved example
    say: (c) =>
      "Everyday search runs on a vector index, and answers in milliseconds." +
      (c.askExamples.length ? " Or just ask, in your own words, and a language model writes the Cypher for you." : ""),
    tail: 1.2,
    async run(s, c) {
      await s.top(300);
      await s.click(".search-box input");
      await s.type("birthday cake");
      await s.note("Vector index", "search by what a photo looks like");
      await s.moveTo(1000, 520, 700);
      const ask = c.askExamples[2] ?? c.askExamples[0];
      if (ask) await s.when("Or just ask");
      else await s.at(1);
      await s.note(null);
      if (ask) {
        await s.click(".search-box .clear", { settleMs: 500 });
        await s.click(s.page.locator(".examples button", { hasText: ask }), { settleMs: 400 });
        await s.waitFor(".answer", 30000);
        await s.note("Plain English", "translated to Cypher over the same graph");
        await s.moveTo(1050, 330, 700);
      }
      await s.at(1);
    },
  },
  {
    id: "store",
    say: "All of it is one Relate store on disk, inside the app's own process. No database server: the graph and its vector, full-text and spatial indexes live in one place.",
    tail: 0.7,
    async run(s) {
      await s.note(null);
      await s.goto("/demo/store", 900);
      await s.hover(".main-header .sub code", 700);
      await s.when("No database server", -200);
      await s.hover(".stat-grid > * >> nth=1", 700).catch(() => {});
      await s.when("the graph and its vector", -600);
      // down to the list of indexes
      const y = await s.page.locator("text=Indexes and constraints").first().evaluate((el) => el.getBoundingClientRect().top).catch(() => 800);
      await s.scrollPage(Math.max(0, y - 90), 1600);
      if (await s.exists("text=photo_embedding")) await s.zoom("text=photo_embedding", 1.35, 900);
      await s.at(1);
    },
  },
  {
    id: "end",
    say: "photoGRAPH. Your photos, connected, on Relate.",
    direction: NAME,
    lead: 0.9,
    tail: 2.2,
    async run(s, c) {
      await s.showPointer(false);
      const credit = c.lib.source ? `<div class="small">Sample photos: ${c.lib.source.name}, ${c.lib.source.license}</div>` : "";
      await s.card(
        brand(`
          <div class="tag">A photo library that understands how your photos connect.</div>
          <div class="pill">Built on Relate, the embedded graph database from Neo4j</div>
          <div class="url">${config.repoUrl}</div>
          ${credit}`),
        800,
      );
      await s.zoom(null, 1, 0);
      await s.at(1);
    },
  },
];

/** What is on screen before the first frame is recorded. */
export async function opening(s: Stage): Promise<void> {
  await s.goto("/library?view=months", 800);
  await s.card(brand(`<div class="tag">A photo library that understands how your photos connect.</div><div class="pill">Relate by Neo4j Hackathon 2026</div>`), 0);
}
