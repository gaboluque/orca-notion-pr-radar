import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTranscript, projectDirName } from "./chat.ts";

const L = (o: object) => JSON.stringify(o);
const u = (text: string, extra = {}) => L({ type: "user", sessionId: "s1", timestamp: "t", message: { content: text }, ...extra });
const a = (content: object[]) => L({ type: "assistant", sessionId: "s1", timestamp: "t", message: { content } });

test("projectDirName: non-alphanumerics become dashes", () => {
  assert.equal(projectDirName("/Users/g/.bb/x_y"), "-Users-g--bb-x-y");
});

test("parseTranscript: keeps chat, drops meta, reminders, results and partial first line", () => {
  const raw = [
    'partial garbage {"cut',
    u("fix the bug"),
    u("meta", { isMeta: true }),
    u("<system-reminder>hidden</system-reminder>"),
    a([{ type: "thinking", thinking: "hm" }, { type: "text", text: "On it." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls  -la" } }]),
    L({ type: "user", sessionId: "s1", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "big output" }] } }),
    a([{ type: "text", text: "Done." }]),
  ].join("\n");
  const c = parseTranscript(raw, 100_000, 0);
  assert.deepEqual(c.messages.map((m) => [m.role, m.text]), [["user", "fix the bug"], ["assistant", "On it."], ["tool", "Bash: ls -la"], ["assistant", "Done."]]);
  assert.equal(c.session, "s1");
  assert.equal(c.state, "idle");
});

test("parseTranscript: task notifications become a quiet line, not a user message", () => {
  const raw = u("<task-notification>\n<task-id>x</task-id>\n<summary>Agent \"Levi\" completed</summary>\n<result>long report</result>\n</task-notification>");
  assert.deepEqual(parseTranscript(raw, 1, 0).messages.map((m) => [m.role, m.text]), [["tool", 'Background task finished: Agent "Levi" completed']]);
});

test("parseTranscript: unanswered tool call is waiting, fresh file is working", () => {
  const raw = a([{ type: "tool_use", id: "t9", name: "Edit", input: { file_path: "/x.ts" } }]);
  assert.equal(parseTranscript(raw, 100_000, 0).state, "waiting");
  assert.equal(parseTranscript(raw, 100_000, 95_000).state, "working");
});
