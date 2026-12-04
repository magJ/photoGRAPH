import { useState } from "react";
import { post, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Cypher, Loading } from "../components/common";
import { ResultView } from "../components/ResultView";
import examples from "../ask-examples.json";

// cached by scripts/warm-ask-cache.ts, so they work without an API key
const EXAMPLES: Record<string, string[]> = examples;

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
