import { appendFile, chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const name = "peli-bridge";
export const inject = ["connection", "webApp", "webServer"];

const NAVIGATE_PATH = "/peli/navigate";
const PENDING_PATH = "/peli/pending";
const MAX_BODY_BYTES = 8 * 1024;
const PENDING_TTL_MS = 30_000;

function sendJson(res, status, payload) {
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	res.end(JSON.stringify(payload));
}

async function readBoundedBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.byteLength;
		if (size > MAX_BODY_BYTES) {
			req.resume();
			return null;
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, size).toString("utf8");
}

export function apply(ctx) {
	/** One-shot navigation request written by the Peli desktop app and consumed by the page. */
	let pending = null;
	/**
	 * Local diagnostic trail for the companion channel. It records only route
	 * outcomes (never identifiers of the user's sessions beyond the count), so a
	 * page that fails to load the client entry is distinguishable from one that
	 * simply had nothing to do.
	 */
	const traceFile = join(process.env.HOME ?? process.cwd(), ".dsh", "peli", "navigate.log");
	let polls = 0;
	let tracedFirstPoll = false;
	const trace = (event, data) => {
		void appendFile(traceFile, `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`, "utf8").catch(() => undefined);
	};

	const rejected = (req, res) => {
		const admission = ctx.connection.admit({
			headers: req.headers,
			method: req.method,
			url: req.url,
			signal: req.signal,
			socket: req.socket,
		});
		if (!("rejection" in admission)) return false;
		res.statusCode = admission.rejection;
		res.end();
		return true;
	};

	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: NAVIGATE_PATH,
		handler: async (req, res) => {
			if (rejected(req, res)) return;
			if (req.method !== "POST") {
				res.statusCode = 405;
				res.setHeader("allow", "POST");
				res.end();
				return;
			}
			let text;
			try {
				text = await readBoundedBody(req);
			} catch {
				sendJson(res, 400, { code: "bad-request", message: "request body unreadable" });
				return;
			}
			if (text === null) {
				sendJson(res, 413, { code: "payload-too-large", message: "request body is too large" });
				return;
			}
			let sessionId;
			try {
				sessionId = JSON.parse(text)?.sessionId;
			} catch {
				sendJson(res, 400, { code: "bad-request", message: "request body must be JSON" });
				return;
			}
			if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 256) {
				sendJson(res, 400, { code: "bad-request", message: "sessionId must be a non-empty string" });
				return;
			}
			pending = { sessionId, at: Date.now() };
			trace("navigate:queued", { polls });
			sendJson(res, 200, { ok: true });
		},
	}), `peli-bridge: POST ${NAVIGATE_PATH}`);

	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: PENDING_PATH,
		handler: async (req, res) => {
			if (rejected(req, res)) return;
			if (req.method !== "GET") {
				res.statusCode = 405;
				res.setHeader("allow", "GET");
				res.end();
				return;
			}
			polls += 1;
			if (!tracedFirstPoll) {
				tracedFirstPoll = true;
				trace("poll:first", {});
			}
			const fresh = pending !== null && Date.now() - pending.at <= PENDING_TTL_MS ? pending : null;
			pending = null;
			if (fresh !== null) trace("pending:consumed", { polls });
			sendJson(res, 200, { sessionId: fresh === null ? null : fresh.sessionId });
		},
	}), `peli-bridge: GET ${PENDING_PATH}`);

	const file = join(process.env.HOME ?? process.cwd(), ".dsh", "peli", "connection.json");
	const publish = async () => {
		const root = ctx.webApp.getAdvertisedUrl();
		const entries = [];
		ctx.emit("webserver/entry-url", root, entries);
		const authenticated = entries.find((entry) => entry.open)?.url ?? entries[0]?.url;
		if (typeof authenticated !== "string") throw new Error("DSH did not publish an authenticated entry URL");
		const tokenized = new URL(authenticated);
		tokenized.pathname = `${tokenized.pathname.replace(/\/$/u, "")}/connect`;
		tokenized.searchParams.set("interactions", "answer");
		const temporary = `${file}.${process.pid}.tmp`;
		await mkdir(dirname(file), { recursive: true, mode: 0o700 });
		await writeFile(temporary, `${JSON.stringify({ version: 1, url: tokenized.href, pid: process.pid })}\n`, { encoding: "utf8", mode: 0o600 });
		await chmod(temporary, 0o600);
		await rename(temporary, file);
	};
	const publishSafely = () => void publish().catch((error) => console.error("peli-bridge: could not publish pairing file", error));
	ctx.effect(() => {
		publishSafely();
		return () => {};
	}, "peli-bridge: local pairing file");
	ctx.on("app-boot/config-reload", publishSafely);
}
