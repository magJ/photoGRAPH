/**
 * Demo: Relate's live read-only follower. Starts `relate serve --read-only=live --mcp stdio` on the
 * app's store, reads a person's name over MCP, renames them through the running app's API,
 * and reads again from the same MCP process. Needs `npm start` running. Usage: tsx scripts/demo-live-follower.ts
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const p = spawn("relate", ["serve", "--database", "data/photograph", "--read-only=live", "--preview", "hybrid-search", "--mcp", "stdio"], { stdio: ["pipe", "pipe", "inherit"] });
const rl = createInterface({ input: p.stdout });
const pending = new Map<number, (v: any) => void>();
rl.on("line", (l) => { try { const j = JSON.parse(l); pending.get(j.id)?.(j); } catch { console.log("non-json:", l.slice(0, 120)); } });
let id = 0;
const call = (method: string, params: any) => new Promise<any>((res) => { const i = ++id; pending.set(i, res); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
console.log("server:", init.result?.serverInfo);
const tools = await call("tools/list", {});
console.log("tools:", tools.result.tools.map((t: any) => t.name));
const read = async () => JSON.parse((await call("tools/call", { name: "read_cypher", arguments: { statement: "MATCH (p:Person {id: 'album3:3'}) RETURN p.name AS name" } })).result.content[0].text).rows[0].name;
console.log("before:", await read());
const r = await fetch("http://localhost:8787/api/person/album3%3A3", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Grandma Zhang" }) });
console.log("app rename:", r.status, await r.text());
await new Promise((r) => setTimeout(r, 1500));
console.log("after (same MCP process):", await read());
await fetch("http://localhost:8787/api/person/album3%3A3", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Zhang Xiaoli" }) });
await new Promise((r) => setTimeout(r, 1500));
console.log("restored:", await read());
p.kill();
