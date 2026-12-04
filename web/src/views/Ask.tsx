import { useState } from "react";
import { post, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Cypher, Loading } from "../components/common";
import { ResultView } from "../components/ResultView";

const EXAMPLES: Record<string, string[]> = {
  album1: [
    "Which trips was my boyfriend on, and how many photos of him from each?",
    "Where did we eat the night before the museum in Zunyi?",
    "Who have I photographed with Wang Zhihao, and where?",
    "Photos of cats taken in Nanjing",
    "What's the shortest chain linking Lin Kexin and Zhang Chenyang?",
    "Sunset photos from trips, not at home",
  ],
  album2: [
    "Which cities did we visit together, and when was the first time?",
    "Photos of my boyfriend near the sea",
    "What did we eat on our trips?",
    "Selfies of the two of us at night",
  ],
  album3: [
    "Photos of Mom and Dad together, by year",
    "Where did the family go for Chinese New Year each year?",
    "Which trips did my wife come on?",
    "Photos of my nephew outdoors",
  ],
};

export function AskView({ library, openPhoto }: ViewProps) {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<QueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask(q = question) {
    if (!q.trim()) return;
    setQuestion(q);
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      setResult(await post<QueryResult>("/api/ask", { library, question: q }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const failed = result && result.attempts?.length && result.attempts[result.attempts.length - 1].error;
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Ask</h1>
          <div className="sub">Your question becomes one Cypher query against the Relate store. The query is shown, so every answer can be checked.</div>
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <div className="ask-box">
            <input placeholder="Ask about your photos…" value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} autoFocus />
            <button className="btn primary" onClick={() => ask()} disabled={busy}>
              {busy ? "Thinking…" : "Ask"}
            </button>
          </div>
          <div className="examples">
            {(EXAMPLES[library] ?? EXAMPLES.album1).map((x) => (
              <button key={x} onClick={() => ask(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
        {busy ? <Loading label="Writing Cypher and querying Relate" /> : null}
        {err ? <div className="error">{err}</div> : null}
        {result ? (
          <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {result.explanation ? <div className="panel">{result.explanation}</div> : null}
            {result.embed ? (
              <div className="muted">
                Visual part embedded as <code>$vector</code>: “{result.embed}”
              </div>
            ) : null}
            {result.attempts && result.attempts.length > 1 ? (
              <details>
                <summary className="muted">
                  {result.attempts.length - 1} repaired attempt{result.attempts.length > 2 ? "s" : ""} (Relate's error was fed back to the model)
                </summary>
                {result.attempts
                  .filter((a) => a.error)
                  .map((a, i) => (
                    <div key={i} style={{ marginTop: 8 }}>
                      <div className="error">{a.error}</div>
                      <Cypher code={a.cypher} />
                    </div>
                  ))}
              </details>
            ) : null}
            {failed ? <div className="error">Couldn't produce a working query: {failed}</div> : null}
            <ResultView result={result} onOpenPhoto={openPhoto} />
            <div className="faint">model: {result.model}</div>
          </div>
        ) : null}
      </div>
    </>
  );
}
