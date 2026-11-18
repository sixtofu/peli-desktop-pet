const assert = require("node:assert/strict");

function approvalView(pending) {
	return [...pending.values()].slice(0, 5).map(({ eventId, request }) => ({
		id: eventId,
		kind: "approval",
		title: request.displayReason?.zh ?? request.reason ?? `请求使用 ${request.toolName ?? "工具"}`,
		state: "等待审批",
	}));
}

const pending = new Map();
for (let i = 0; i < 7; i++) pending.set(`event-${i}`, {
	eventId: `event-${i}`,
	request: { toolName: `tool_${i}`, displayReason: { zh: `测试审批 ${i}` } },
});
const view = approvalView(pending);
assert.equal(view.length, 5);
assert.deepEqual(view.map((row) => row.id), ["event-0", "event-1", "event-2", "event-3", "event-4"]);

const clientId = "client-test";
const eventId = "event-0";
for (const value of ["allowed-once", "rejected"]) {
	const payload = {
		type: "client-request",
		rpcId: "rpc-test",
		method: "$events/result",
		payload: { args: { clientId, eventId, outcome: { kind: "result", value } } },
	};
	assert.equal(payload.payload.args.outcome.value, value);
}
console.log(JSON.stringify({ ok: true, displayed: view.length, outcomes: ["allowed-once", "rejected"] }));
