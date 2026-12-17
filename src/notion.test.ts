import { test } from "node:test";
import assert from "node:assert/strict";
import { pageIdOfUrl, parseTicket, statusOptionsOf, shortSprint, sprintOfView, ticketNumber } from "./notion.ts";

test("parseTicket maps a Kanban page", () => {
  const t = parseTicket({
    url: "https://app.notion.com/p/abc",
    properties: {
      id: { unique_id: { prefix: "ENGR", number: 11115 } },
      Projects: { title: [{ plain_text: "Migrate " }, { plain_text: "agent-service" }] },
      Status: { select: { name: "In Review" } },
      Engineers: { people: [{ name: "Jane Doe" }, { id: "x" }] },
      Priority: { select: { name: "P1 🔥" } },
      Sprint: { multi_select: [{ name: "Sprint 129 (10/28-11/10)" }, { name: "Sprint 130 (11/11-11/24)" }] },
    },
  });
  assert.deepEqual(t, {
    ticket: "ENGR-11115", ttitle: "Migrate agent-service", icon: null, notion: "https://app.notion.com/p/abc",
    status: "In Review", sprint: "Sprint 130", sprints: ["Sprint 129", "Sprint 130"], priority: "P1", engineers: ["Jane Doe"],
  });
});

test("parseTicket tolerates missing fields; rejects pages without id/url", () => {
  const t = parseTicket({ url: "u", properties: { id: { unique_id: { prefix: "ENGR", number: 1 } } } });
  assert.equal(t?.status, null);
  assert.equal(t?.sprint, null);
  assert.equal(t?.priority, null);
  assert.deepEqual(t?.engineers, []);
  assert.equal(parseTicket({ properties: {} }), null);
});

test("helpers", () => {
  assert.equal(shortSprint("Next Up"), "Next Up");
  assert.equal(ticketNumber("ENGR-12197"), 12197);
});

test("sprintOfView reads the Sprint quick filter", () => {
  const view = { quick_filters: {
    a: { people: { contains: "u" } },
    b: { multi_select: { contains: "Sprint 130 (11/11-11/24)" } },
  } };
  assert.equal(sprintOfView(view), "Sprint 130");
  assert.equal(sprintOfView({ quick_filters: { a: { people: { contains: "u" } } } }), null);
  assert.equal(sprintOfView({}), null);
});

test("pageIdOfUrl takes the trailing 32-hex id", () => {
  assert.equal(pageIdOfUrl("https://www.notion.so/Some-Title-3c04a221215c81cbb8cfedf6f52ffeeb"), "3c04a221215c81cbb8cfedf6f52ffeeb");
  assert.equal(pageIdOfUrl("https://app.notion.com/p/3c04a221215c81cbb8cfedf6f52ffeeb?pvs=4"), "3c04a221215c81cbb8cfedf6f52ffeeb");
  assert.equal(pageIdOfUrl("https://www.notion.so/engr-1"), null);
});

test("statusOptionsOf reads select or status options in order", () => {
  assert.deepEqual(statusOptionsOf({ properties: { Status: { select: { options: [{ name: "Ready" }, { name: "Complete" }] } } } }), ["Ready", "Complete"]);
  assert.deepEqual(statusOptionsOf({ properties: { Status: { status: { options: [{ name: "A" }] } } } }), ["A"]);
  assert.deepEqual(statusOptionsOf({}), []);
});
