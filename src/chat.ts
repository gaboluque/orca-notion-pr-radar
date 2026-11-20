import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const TAIL_BYTES = 6 * 1024 * 1024; // transcripts carry big request blobs: read only the end
const MAX_TEXT = 6_000;
const MAX_MESSAGES = 150;
const WORKING_MS = 20_000;

export const projectsRoot = () => process.env.CLAUDE_PROJECTS_DIR ?? join(homedir(), ".claude", "projects");

/** Claude Code names a project dir after the cwd with every non-alphanumeric turned into "-". */
export const projectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  at: string;
}
export interface Chat {
  state: "working" | "waiting" | "idle";
  /** Who spoke last: "assistant" while idle means the agent finished and it is your turn. */
  lastRole: ChatMessage["role"] | null;
  mtimeMs: number;
  session: string;
  messages: ChatMessage[];
}

const clip = (s: string) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + "\n…" : s);

/** One line per tool call: the name plus its most telling argument. */
function toolLine(name: string, input: Record<string, unknown> | undefined): string {
  const i = input ?? {};
  const arg = [i.command, i.file_path, i.pattern, i.path, i.url, i.query, i.description, i.prompt, i.skill]
    .find((v) => typeof v === "string") as string | undefined;
  return arg ? `${name}: ${arg.replace(/\s+/g, " ").slice(0, 160)}` : name;
}

/** Turns transcript JSONL (possibly starting mid-line) into readable messages. Skips hidden, meta and tool-result noise. */
export function parseTranscript(raw: string, now = Date.now(), mtimeMs = now): Chat {
  const messages: ChatMessage[] = [];
  const pending = new Set<string>(); // tool_use ids with no result yet
  let session = "";
  for (const line of raw.split("\n")) {
    if (!line.startsWith("{")) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain || o.isMeta) continue;
    if (o.sessionId) session = o.sessionId;
    const content = o.message?.content;
    const at = String(o.timestamp ?? "");
    if (o.type === "user") {
      const blocks: any[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
      for (const b of blocks) {
        if (b.type === "tool_result") pending.delete(b.tool_use_id);
        else if (b.type === "text" && b.text.trim().startsWith("<task-notification>")) {
          // Claude Code injects this as a "user" turn when a background agent finishes: not something you typed.
          const summary = /<summary>([\s\S]*?)<\/summary>/.exec(b.text)?.[1].replace(/\s+/g, " ").trim();
          messages.push({ role: "tool", text: `Background task finished${summary ? ": " + summary.slice(0, 140) : ""}`, at });
        } else if (b.type === "text" && b.text.trim() && !/^<(system-reminder|local-command|command-name)/.test(b.text.trim())) messages.push({ role: "user", text: clip(b.text.trim()), at });
      }
    } else if (o.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === "text" && b.text.trim()) messages.push({ role: "assistant", text: clip(b.text.trim()), at });
        else if (b.type === "tool_use") {
          pending.add(b.id);
          messages.push({ role: "tool", text: toolLine(b.name, b.input), at });
        }
      }
    }
  }
  const age = now - mtimeMs;
  const state = age < WORKING_MS ? "working" : pending.size ? "waiting" : "idle";
  return { state, lastRole: messages.at(-1)?.role ?? null, mtimeMs, session, messages: messages.slice(-MAX_MESSAGES) };
}

/** Newest transcript for a worktree path, or null if that worktree never ran Claude. */
export async function findTranscript(worktreePath: string, root = projectsRoot()): Promise<{ file: string; mtimeMs: number } | null> {
  const dir = join(root, projectDirName(worktreePath));
  let names: string[];
  try { names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")); } catch { return null; }
  let best: { file: string; mtimeMs: number } | null = null;
  for (const n of names) {
    const file = join(dir, n);
    const { mtimeMs } = await stat(file);
    if (!best || mtimeMs > best.mtimeMs) best = { file, mtimeMs };
  }
  return best;
}

async function readTail(file: string, bytes = TAIL_BYTES): Promise<string> {
  const h = await open(file, "r");
  try {
    const { size } = await h.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await h.read(buf, 0, buf.length, start);
    return buf.toString("utf8");
  } finally {
    await h.close();
  }
}

export async function readChat(worktreePath: string): Promise<Chat | null> {
  const t = await findTranscript(worktreePath);
  if (!t) return null;
  return parseTranscript(await readTail(t.file), Date.now(), t.mtimeMs);
}

/** Cheap status for the row badge: only the end of the file, no messages. */
export async function readChatStatus(worktreePath: string): Promise<Pick<Chat, "state" | "lastRole" | "mtimeMs"> | null> {
  const t = await findTranscript(worktreePath);
  if (!t) return null;
  const { state, lastRole, mtimeMs } = parseTranscript(await readTail(t.file, 512 * 1024), Date.now(), t.mtimeMs);
  return { state, lastRole, mtimeMs };
}
