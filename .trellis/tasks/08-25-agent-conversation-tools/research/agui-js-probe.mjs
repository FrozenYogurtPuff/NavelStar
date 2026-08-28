// JS half of the AG-UI version handshake: @ag-ui/client 0.0.58 against the real
// backend (ag-ui-protocol 0.1.20) driven by a TestModel.
import { HttpAgent } from "@ag-ui/client";

const url = `http://127.0.0.1:8765/agent/chat`;
const threadId = process.argv[2] ?? "js-probe-1";
const focus = JSON.stringify({ kind: "chapter", id: "c1" });

const agent = new HttpAgent({
  url,
  threadId,
  headers: {
    "x-agent-thread-id": threadId,
    "x-agent-focus": focus,
  },
});

const events = [];
const toolCalls = [];
agent.subscribe({
  onEvent: ({ event }) => {
    events.push(event.type);
    if (event.type === "RUN_ERROR") console.log("RUN_ERROR_EVENT:", JSON.stringify(event));
    if (event.type === "TOOL_CALL_START") toolCalls.push({ id: event.toolCallId, name: event.toolCallName });
    if (event.type === "TOOL_CALL_RESULT") {
      const hit = toolCalls.find((c) => c.id === event.toolCallId);
      if (hit) hit.result = event.content;
    }
  },
});

agent.addMessage({ id: "m1", role: "user", content: "沈砚是谁？" });

const result = await agent.runAgent({
  forwardedProps: { contextText: "【正在参考】\n- 设定卡 · 沈砚" },
});

console.log("EVENTS_TOTAL:", events.length);
console.log("EVENT_KINDS:", JSON.stringify([...new Set(events)].sort()));
console.log("TOOL_CALLS:", JSON.stringify(toolCalls, null, 0).slice(0, 600));
console.log("NEW_MESSAGES:", JSON.stringify(result.newMessages?.map((m) => ({ role: m.role, hasContent: !!m.content })) ?? []));
console.log("AGENT_MESSAGES:", agent.messages.length);
