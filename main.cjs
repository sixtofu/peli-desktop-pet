const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage } = require("electron");
const { join } = require("node:path");
const { appendFile, readFile, rename, stat, writeFile } = require("node:fs/promises");

const { WebSocket } = require("ws");
const autostart = require("./autostart.cjs");
const { execFile } = require("node:child_process");

const here = __dirname;
const statePath = () => join(app.getPath("userData"), "peli-window.json");
const logPath = () => join(app.getPath("userData"), "peli-approval.log");
/** Keeps the local diagnostic log bounded instead of growing without limit. */
const LOG_MAX_BYTES = 2 * 1024 * 1024;
let logBytes;
function log(event, data = {}) {
	void (async () => {
		try {
			const path = logPath();
			if (logBytes === undefined) logBytes = await stat(path).then((s) => s.size).catch(() => 0);
			if (logBytes > LOG_MAX_BYTES) {
				await rename(path, `${path}.1`).catch(() => undefined);
				logBytes = 0;
			}
			const line = `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`;
			await appendFile(path, line, "utf8");
			logBytes += Buffer.byteLength(line);
		} catch {
			// Diagnostics must never break the pet; a full disk or a denied path is not actionable here.
		}
	})();
}
let window;
let tray;
let quitting = false;
let panelOpen = false;
let menuOpen = false;
let petSize = "medium";
/**
 * Size ladder. The previous "small" is now the standard size, so the whole pet
 * sits one step smaller: 130 / 170 / 220 CSS px of artwork.
 */
const PET_SIZES = {
	// Keep the native window close to the 192:208 artwork instead of wrapping it
	// in a large square. Overlays may grow the window, but their transparent
	// remainder stays click-through.
	small: { width: 154, height: 160, art: 130 },
	medium: { width: 194, height: 202, art: 170 },
	large: { width: 244, height: 256, art: 220 },
};
let dshOrigin;
let approvalSocket;
let eventClientId;
const pendingApprovals = new Map();

/**
 * Errors that still need a human decision.
 *
 * A failure is not a terminal state: the user has to go back into the session
 * and decide what to do. A timeout would drop the only on-screen signal, so an
 * alert lives until the session resumes, the user opens it, or they dismiss it.
 */
const sessionAlerts = new Map();
const sessionRunning = new Map();
let recentSessions = [];

async function readState() {
	try {
		const value = JSON.parse(await readFile(statePath(), "utf8"));
		return value && typeof value === "object" ? value : {};
	} catch { return {}; }
}
async function patchState(patch) {
	const next = { ...(await readState()), ...patch };
	await writeFile(statePath(), JSON.stringify(next), "utf8").catch(() => undefined);
}
async function savedPosition() {
	const value = await readState();
	return Number.isFinite(value.x) && Number.isFinite(value.y) ? { x: value.x, y: value.y } : undefined;
}
async function persistPosition() {
	if (!window || window.isDestroyed() || !usableWorkArea()) return;
	const [x, y] = window.getPosition();
	await patchState({ x, y });
}
function clampPosition(x, y, width = 310, height = 300) {
	const area = screen.getDisplayNearestPoint({ x, y }).workArea;
	return {
		x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
		y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
	};
}
function sendState() {
	if (!window || window.isDestroyed()) return;
	window.webContents.send("peli:desktop-state", { panelOpen, visible: window.isVisible(), alwaysOnTop: window.isAlwaysOnTop() });
}
function toggleVisible() {
	if (!window || window.isDestroyed()) return;
	if (window.isVisible()) window.hide(); else window.showInactive();
	refreshTray(); sendState();
}
/** Extra height requested by the approval panel and the radial menu, in CSS px. */
let panelExtra = 0;
let menuExtra = 0;
let menuWidth = 0;
let bubbleExtra = 0;

/**
 * Recompute window bounds from the base pet size plus any open overlay.
 *
 * The renderer draws the pet horizontally centred and bottom-aligned, so the
 * window must keep the pet's centre x and its bottom edge fixed. Anchoring the
 * right edge instead would slide the pet sideways whenever the panel widens
 * the window.
 */
function applyLayout() {
	if (!window || window.isDestroyed()) return;
	const before = window.getBounds();
	const base = PET_SIZES[petSize];
	const width = panelOpen ? Math.max(390, base.width) : (menuOpen ? Math.max(menuWidth || 282, base.width) : base.width);
	// One overlay at a time: the panel owns the frame when open, then the radial
	// menu, otherwise a bubble may reserve the height it actually needs.
	const extra = panelOpen ? panelExtra : (menuOpen ? menuExtra : bubbleExtra);
	const height = base.height + extra;
	const centreX = before.x + before.width / 2;
	const area = screen.getDisplayNearestPoint({ x: Math.round(centreX), y: before.y + before.height }).workArea;
	const bottom = before.y + before.height;
	const x = Math.round(Math.max(area.x, Math.min(centreX - width / 2, area.x + area.width - width)));
	const y = Math.round(Math.max(area.y, Math.min(bottom - height, area.y + area.height - height)));
	const sizeChanged = before.width !== width || before.height !== height;
	if (sizeChanged) hitSurface = null;
	window.setBounds({ x, y, width, height }, false);
}
function resizePet(size) {
	if (!window || window.isDestroyed() || !PET_SIZES[size]) return;
	petSize = size;
	applyLayout();
	window.webContents.send("peli:size", { size, art: PET_SIZES[size].art });
	refreshTray();
}
function setPanel(open, notifyRenderer = true) {
	panelOpen = Boolean(open);
	if (panelOpen) menuOpen = false;
	applyLayout();
	if (notifyRenderer) window?.webContents.send("peli:panel", { open: panelOpen });
	refreshTray(); sendState();
}
function resetPosition() {
	if (!window || window.isDestroyed()) return;
	const area = screen.getPrimaryDisplay().workArea;
	const bounds = window.getBounds();
	window.setPosition(area.x + area.width - bounds.width - 24, area.y + area.height - bounds.height - 24, false);
	window.showInactive();
}
function refreshTray() {
	if (!tray) return;
	tray.setContextMenu(Menu.buildFromTemplate([
		{ label: window?.isVisible() ? "隐藏 Peli" : "显示 Peli", click: toggleVisible },
		{ label: panelOpen ? "关闭 Peli 面板" : "打开 Peli 面板", click: () => setPanel(!panelOpen) },
		{ type: "separator" },
		{ label: "始终置顶", type: "checkbox", checked: window?.isAlwaysOnTop() ?? true, click: (item) => { window?.setAlwaysOnTop(item.checked, "floating"); sendState(); } },
		{ label: "开机自动启动", type: "checkbox", checked: autostart.isEnabled(app.getPath("home")), click: (item) => void toggleAutoStart(item.checked) },
		{ label: "在程序坞中显示", type: "checkbox", checked: dockVisible, click: (item) => void setDockVisible(item.checked) },
		{ label: "重置桌宠位置", click: resetPosition },
		{ type: "separator" },
		{ label: "退出 Peli", click: () => { quitting = true; app.quit(); } },
	]));
}
/** Whether Peli also appears in the Dock; a menu-bar-only pet is the default. */
let dockVisible = true;

function autostartTarget() {
	return { program: process.execPath, appPath: app.isPackaged ? "" : app.getAppPath() };
}

async function toggleAutoStart(enabled) {
	const { program, appPath } = autostartTarget();
	try {
		const result = await autostart.setEnabled(app.getPath("home"), enabled, program, appPath);
		log("autostart", { requested: enabled, enabled: result.enabled, program, appPath });
	} catch (error) {
		log("autostart:error", { message: error instanceof Error ? error.message : String(error) });
	}
	refreshTray();
}

async function setDockVisible(visible) {
	dockVisible = Boolean(visible);
	if (dockVisible) app.dock?.show(); else app.dock?.hide();
	await patchState({ dockVisible });
	log("dock", { visible: dockVisible });
	refreshTray();
}

function createTray() {
	const image = nativeImage.createFromPath(join(here, "trayTemplate.png"));
	image.setTemplateImage(true);
	tray = new Tray(image);
	tray.setToolTip("Peli");
	tray.on("click", toggleVisible);
	refreshTray();
	// The menu bar item is the pet's permanent home; a second app instance exits
	// on the single-instance lock instead of fighting for the same slot.
	log("tray:created", { autostart: autostart.isEnabled(app.getPath("home")), dockVisible, packaged: app.isPackaged });
}
function localizedReason(value) {
	if (typeof value === "string") return value;
	if (!value || typeof value !== "object") return undefined;
	return typeof value.zh === "string" ? value.zh : typeof value["zh-CN"] === "string" ? value["zh-CN"] : typeof value.en === "string" ? value.en : undefined;
}
function approvalView() {
	return [...pendingApprovals.values()].slice(0, 5).map(({ eventId, request }) => ({
		id: eventId,
		kind: "approval",
		title: localizedReason(request.displayReason) ?? (typeof request.reason === "string" ? request.reason : `请求使用 ${String(request.toolName ?? "工具")}`),
		state: "等待审批",
		toolName: String(request.toolName ?? ""),
		callId: typeof request.callId === "string" ? request.callId : undefined,
	}));
}
async function refreshRecentSessions() {
	if (!dshOrigin || !window || window.isDestroyed()) return;
	try {
		const response = await window.webContents.session.fetch(`${dshOrigin}/api/session/list`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ type: "client-request", rpcId: rpcId(), method: "session/list", payload: { args: { _request: {} } } }),
		});
		if (!response.ok) { log("sessions:list-error", { status: response.status }); return; }
		const envelope = await response.json();
		if (envelope?.result?.ok === false) { log("sessions:list-error", envelope.result.error ?? {}); return; }
		const items = envelope?.result?.value?.items ?? envelope?.result?.items;
		if (!Array.isArray(items)) return;
		const seen = new Set();
		const cleaned = items
			.filter((item) => item && typeof item.sessionId === "string" && !seen.has(item.sessionId) && (seen.add(item.sessionId), true))
			.map((item) => {
				let title = typeof item.projections?.values?.title === "string" && item.projections.values.title.trim()
					? item.projections.values.title
					: item.blank ? "新会话" : "未命名会话";
				title = title.replace(/^#+\s*/, "").replace(/\s*>\s*$/, "").trim() || title.trim() || "未命名会话";
				return {
					id: item.sessionId,
					title,
					cwd: typeof item.cwd === "string" ? item.cwd.split("/").pop() || item.cwd : "",
					running: Boolean(item.running),
					updatedAt: Number(item.updatedAt) || 0,
				};
			})
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, 5);
		recentSessions = cleaned;
		window.webContents.send("peli:recent-sessions", recentSessions);
	} catch (error) { log("sessions:list-error", { error: error instanceof Error ? error.message : String(error) }); }
}
function publishAgentState() {
	const running = [...sessionRunning.values()].filter(Boolean).length;
	window?.webContents.send("peli:agent-state", { running, approvals: pendingApprovals.size });
}
function publishAlerts() {
	window?.webContents.send("peli:alerts", [...sessionAlerts.entries()].map(([sessionId, alert]) => ({ sessionId, ...alert })));
}

function clearAlert(sessionId) {
	if (typeof sessionId !== "string" || sessionId.length === 0) return;
	if (!sessionAlerts.delete(sessionId)) return;
	log("alert:cleared", { sessionId, remaining: sessionAlerts.size });
	publishAlerts();
}

function publishApprovals() {
	window?.webContents.send("peli:approvals", approvalView());
	publishAgentState();
}
function rpcId() { return `peli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; }
async function answerApproval(eventId, value) {
	if (!dshOrigin || !eventClientId || !pendingApprovals.has(eventId)) throw new Error("审批请求已失效");
	if (value !== "allowed-once" && value !== "rejected") throw new Error("无效审批结果");
	const id = rpcId();
	const response = await window.webContents.session.fetch(`${dshOrigin}/api/$events/result`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ type: "client-request", rpcId: id, method: "$events/result", payload: { args: { clientId: eventClientId, eventId, outcome: { kind: "result", value } } } }),
	});
	if (!response.ok) throw new Error(`审批提交失败（HTTP ${response.status}）`);
	const result = await response.json();
	if (result.rpcId !== id || result.result?.ok !== true) throw new Error(result.result?.error?.message ?? "审批提交失败");
	log("approval:decided", { eventId, value });
	pendingApprovals.delete(eventId); publishApprovals();
}
async function openApprovalStream(origin) {
	approvalSocket?.close();
	const cookies = await window.webContents.session.cookies.get({ url: origin });
	const cookie = cookies.map((item) => `${item.name}=${item.value}`).join("; ");
	const wsUrl = new URL("/api/remote.mux", origin); wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
	const socket = new WebSocket(wsUrl, { headers: { Cookie: cookie, Origin: origin } });
	log("socket:connecting", { url: wsUrl.href, cookieCount: cookies.length });
	approvalSocket = socket;
	const streamId = `peli-events-${Date.now().toString(36)}`;
	socket.on("open", () => { log("socket:open", { streamId }); socket.send(JSON.stringify({ type: "open", streamId, endpoint: "$events", payload: { args: {} } })); });
	socket.on("message", (data) => {
		let envelope; try { envelope = JSON.parse(String(data)); } catch { return; }
		// Ordinary broadcasts are the firehose; only decisions and failures matter to the trail.
		if (envelope?.value?.type !== "emit") log("socket:message", { type: envelope?.type, streamId: envelope?.streamId, frameType: envelope?.value?.type, event: envelope?.value?.event });
		if (envelope.type !== "item" || envelope.streamId !== streamId) return;
		const frame = envelope.value;
		if (frame?.type === "ready" && typeof frame.clientId === "string") { eventClientId = frame.clientId; window?.webContents.send("peli:dsh-connection", { connected: true, origin }); return; }
		if (frame?.type === "emit") {
			if (frame.event === "api-session/status" && Array.isArray(frame.args) && typeof frame.args[0] === "string" && typeof frame.args[1] === "boolean") {
				sessionRunning.set(frame.args[0], frame.args[1]);
				// Once the session runs again the failure has been acted on.
				if (frame.args[1]) clearAlert(frame.args[0]);
				publishAgentState(); void refreshRecentSessions();
			}
			if (frame.event === "api-session/added" || frame.event === "api-session/activity" || frame.event === "api-session/removed") void refreshRecentSessions();
			if (frame.event === "api-session/removed" && Array.isArray(frame.args) && typeof frame.args[0] === "string") {
				sessionRunning.delete(frame.args[0]); clearAlert(frame.args[0]); publishAgentState();
			}
			if (frame.event === "api-session/error" && Array.isArray(frame.args)) {
				const sessionId = typeof frame.args[0] === "string" ? frame.args[0] : "";
				const message = String(frame.args[1] ?? "Agent 运行失败");
				log("agent:error", { sessionId, message });
				if (sessionId.length > 0) sessionAlerts.set(sessionId, { message, at: Date.now() });
				publishAlerts();
				window?.webContents.send("peli:attention", { kind: "error", sessionId, message });
			}
			return;
		}
		if (frame?.type === "cancel" && typeof frame.eventId === "string") {
			log("approval:cancel", { eventId: frame.eventId });
			pendingApprovals.delete(frame.eventId); publishApprovals(); return;
		}
		if (frame?.type === "waterfall" && frame.event === "approval/request" && typeof frame.eventId === "string" && frame.request && typeof frame.request === "object") {
			log("approval:request", { eventId: frame.eventId, toolName: frame.request.toolName, callId: frame.request.callId });
			pendingApprovals.set(frame.eventId, { eventId: frame.eventId, request: frame.request });
			publishApprovals(); window?.webContents.send("peli:attention", { kind: "approval" });
		}
	});
	socket.on("close", (code, reason) => {
		log("socket:close", { code, reason: String(reason) });
		if (approvalSocket !== socket) return;
		eventClientId = undefined;
		pendingApprovals.clear(); publishApprovals();
		window?.webContents.send("peli:dsh-connection", { connected: false, error: "审批连接已断开，正在重连…" });
		setTimeout(() => { if (approvalSocket === socket && dshOrigin) void openApprovalStream(dshOrigin); }, 1000);
	});
	socket.on("error", (error) => { log("socket:error", { error: error.message }); window?.webContents.send("peli:dsh-connection", { connected: false, error: error.message }); });
}

async function connectToDsh() {
	try {
		const pairingPath = join(app.getPath("home"), ".dsh", "peli", "connection.json");
		log("pairing:read", { path: pairingPath });
		const pairing = JSON.parse(await readFile(pairingPath, "utf8"));
		if (pairing?.version !== 1 || typeof pairing.url !== "string") throw new Error("invalid pairing file");
		log("pairing:request", { origin: new URL(pairing.url).origin });
		let response;
		try {
			response = await window.webContents.session.fetch(pairing.url);
			log("pairing:response", { status: response.status, location: response.headers.get("location") });
		} catch (error) {
			log("pairing:redirect", { outcome: error instanceof Error ? error.message : String(error) });
		}
		dshOrigin = new URL(pairing.url).origin;
		const apiCookies = await window.webContents.session.cookies.get({ url: dshOrigin });
		if (!apiCookies.some((cookie) => cookie.httpOnly && cookie.name.startsWith("dsh-auth-"))) {
			throw new Error(`pairing did not produce an API cookie${response ? ` (HTTP ${response.status})` : ""}`);
		}
		log("pairing:cookie", { count: apiCookies.length });
		window.webContents.send("peli:dsh-connection", { connected: false, error: "正在连接审批通道…" });
		await openApprovalStream(dshOrigin);
		await refreshRecentSessions();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log("pairing:error", { error: message });
		window?.webContents.send("peli:dsh-connection", { connected: false, error: message });
	}
}

/** Login-time starts can precede display setup, where the work area is empty. */
function usableWorkArea() {
	const area = screen.getPrimaryDisplay().workArea;
	return area && area.width > 200 && area.height > 200 ? area : null;
}

async function waitForDisplay(attempts = 40) {
	for (let index = 0; index < attempts; index += 1) {
		const area = usableWorkArea();
		if (area) return area;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return screen.getPrimaryDisplay().workArea;
}

async function createPet() {
	// Menu-bar residency preferences survive restarts.
	const state = await readState();
	// Menu-bar residency is the default: the pet lives in the status bar and the
	// dock icon is opt-in through the tray menu.
	dockVisible = state.dockVisible === true;
	// A binary launched straight from its bundle starts as an accessory process,
	// so the dock policy has to be set explicitly in both directions.
	if (dockVisible) app.dock?.show(); else app.dock?.hide();
	log("dock:startup", { visible: dockVisible, hasDock: Boolean(app.dock) });
	const saved = await savedPosition();
	const area = await waitForDisplay();
	const base = PET_SIZES[petSize];
	const position = clampPosition(saved?.x ?? area.x + area.width - base.width - 24, saved?.y ?? area.y + area.height - base.height - 24, base.width, base.height);
	window = new BrowserWindow({
		width: PET_SIZES[petSize].width, height: PET_SIZES[petSize].height, ...position, transparent: true, frame: false, resizable: false, movable: true,
		alwaysOnTop: true, hasShadow: false, skipTaskbar: true, show: false, backgroundColor: "#00000000",
		webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
	});
	window.setAlwaysOnTop(true, "floating");
	window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	window.on("move", () => void persistPosition());
	window.on("blur", () => {
		if (!menuOpen || !window || window.isDestroyed()) return;
		const before = window.getBounds();
		menuOpen = false;
		window.webContents.send("peli:dismiss-menu");
		setImmediate(() => {
			if (!window || window.isDestroyed()) return;
			const after = window.getBounds();
			log("menu:dismiss", { reason: "blur", before, after, positionStable: before.x === after.x && before.y === after.y });
		});
	});
	window.on("close", (event) => { if (!quitting) { event.preventDefault(); window.hide(); refreshTray(); } });
	window.on("closed", () => { approvalSocket?.close(); approvalSocket = undefined; window = undefined; });
	await window.loadFile(join(here, "pet.html"));
	// The renderer's CSS default is only a placeholder: publish the configured
	// ladder entry so artwork and window agree from the first frame.
	window.webContents.send("peli:size", { size: petSize, art: PET_SIZES[petSize].art });
	window.showInactive();
	createTray();
	await connectToDsh();
}

ipcMain.on("peli:drag", (_event, position) => {
	if (!window || window.isDestroyed() || !position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
	const bounds = window.getBounds();
	const next = clampPosition(Math.round(position.x), Math.round(position.y), bounds.width, bounds.height);
	window.setPosition(next.x, next.y, false);
});
ipcMain.handle("peli:answer-approval", async (_event, eventId, value) => {
	try { await answerApproval(eventId, value); return { ok: true }; }
	catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
});
ipcMain.on("peli:panel-layout", (_event, layout) => {
	if (!window || window.isDestroyed() || !layout || typeof layout.open !== "boolean") return;
	if (layout.open) {
		const requestedHeight = Number.isFinite(layout.height) ? Math.round(layout.height) : 180;
		panelExtra = Math.max(120, Math.min(340, requestedHeight + 12));
	} else {
		panelExtra = 0;
	}
	applyLayout();
});
ipcMain.on("peli:bubble-layout", (_event, layout) => {
	if (!window || window.isDestroyed() || !layout || typeof layout.open !== "boolean") return;
	const bounds = window.getBounds();
	const base = PET_SIZES[petSize];
	// Space the bubble already has above the pet inside the base window.
	const builtIn = Math.max(0, base.height - base.art - 2);
	if (!layout.open) {
		bubbleExtra = 0;
		applyLayout();
		window.webContents.send("peli:bubble-max", { max: 0, scroll: false });
		return;
	}
	const requested = Number.isFinite(layout.height) ? Math.round(layout.height) : 0;
	// Grow upward only as far as the display actually allows: the bottom edge is
	// pinned, so the ceiling is the distance from that edge to the work area top.
	const area = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y }).workArea;
	const ceiling = Math.max(0, bounds.y + bounds.height - area.y - base.height);
	const wanted = Math.max(0, requested - builtIn);
	bubbleExtra = Math.min(wanted, ceiling, 640);
	applyLayout();
	const max = builtIn + bubbleExtra;
	log("bubble:layout", { requested, builtIn, ceiling, wanted, granted: bubbleExtra, max, scroll: requested > max + 1 });
	window.webContents.send("peli:bubble-max", { max, scroll: requested > max + 1 });
});
ipcMain.on("peli:menu-layout", (_event, layout) => {
	if (!window || window.isDestroyed() || !layout || typeof layout.open !== "boolean") return;
	menuExtra = layout.open ? 92 : 0;
	menuWidth = layout.open && Number.isFinite(layout.width) ? Math.max(282, Math.min(380, Math.ceil(layout.width))) : 0;
	applyLayout();
});
ipcMain.handle("peli:open-session", async (_event, sessionId) => {
	if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "无效会话" };
	if (!dshOrigin || !window || window.isDestroyed()) return { ok: false, error: "尚未连接 DSH" };
	let requested = false;
	try {
		const response = await window.webContents.session.fetch(`${dshOrigin}/peli/navigate`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId }),
		});
		requested = response.ok;
		const responseText = requested ? "" : (await response.text().catch(() => "")).slice(0, 500);
		log("navigate:request", { sessionId, status: response.status, response: responseText || undefined });
		if (!requested) return { ok: false, error: responseText ? `导航请求失败（HTTP ${response.status}）：${responseText}` : `导航请求失败（HTTP ${response.status}）` };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	await new Promise((resolve) => execFile("open", ["-a", "DeepSeek Harness"], () => resolve()));
	// Sending the user to that session is the acknowledgement the alert waited for.
	clearAlert(sessionId);
	return { ok: true, requested, sessionId };
});
ipcMain.on("peli:dismiss-alert", (_event, payload) => clearAlert(typeof payload?.sessionId === "string" ? payload.sessionId : ""));

ipcMain.on("peli:menu-open", (_event, open) => { menuOpen = Boolean(open); });

/**
 * Click-through for the transparent part of the pet window.
 *
 * The window is a rectangle, but the pet only paints a silhouette inside it.
 * Without this, every pixel of the rectangle swallows clicks meant for whatever
 * sits behind the pet. The renderer publishes a coarse alpha mask of that
 * silhouette; the cursor is then tested against it and the window either takes
 * the event or passes it through.
 */
let hitSurface = null;
let dragActive = false;
let ignoringMouse = null;

ipcMain.on("peli:hit-mask", (_event, surface) => {
	if (!window || window.isDestroyed() || !surface || !Number.isInteger(surface.revision) || !Number.isInteger(surface.n)) return;
	const bounds = window.getContentBounds();
	if (surface.width !== bounds.width || surface.height !== bounds.height) return;
	if (typeof surface.data !== "string" || surface.data.length !== surface.n * surface.n) return;
	if (hitSurface && surface.revision <= hitSurface.revision) return;
	const regions = Array.isArray(surface.regions)
		? surface.regions.filter((region) => region && [region.x, region.y, region.width, region.height].every(Number.isFinite))
		: [];
	hitSurface = { ...surface, regions };
	let painted = 0;
	for (const char of surface.data) if (char === "1") painted += 1;
	log("hit-surface", { revision: surface.revision, n: surface.n, painted, ratio: Number((painted / (surface.n * surface.n)).toFixed(3)), regions: regions.length, width: surface.width, height: surface.height });
});
ipcMain.on("peli:drag-active", (_event, state) => { dragActive = Boolean(state?.active); });

function conservativePetBounds(bounds) {
	const base = PET_SIZES[petSize];
	const width = Math.min(bounds.width, base.art + 18);
	const height = Math.min(bounds.height, Math.round(base.art * 1.09) + 12);
	return { x: (bounds.width - width) / 2, y: bounds.height - height, width, height };
}

function contains(region, x, y) {
	return x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height;
}

function cursorInsideInteractiveSurface() {
	if (!window || window.isDestroyed() || !window.isVisible()) return false;
	const point = screen.getCursorScreenPoint();
	const bounds = window.getContentBounds();
	const x = point.x - bounds.x;
	const y = point.y - bounds.y;
	if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return false;
	if (!hitSurface || hitSurface.width !== bounds.width || hitSurface.height !== bounds.height) return contains(conservativePetBounds(bounds), x, y);
	if (hitSurface.regions.some((region) => contains(region, x, y))) return true;
	const n = hitSurface.n;
	const column = Math.min(n - 1, Math.max(0, Math.floor((x / bounds.width) * n)));
	const row = Math.min(n - 1, Math.max(0, Math.floor((y / bounds.height) * n)));
	return hitSurface.data[row * n + column] === "1";
}

setInterval(() => {
	if (!window || window.isDestroyed()) return;
	const ignore = !(dragActive || cursorInsideInteractiveSurface());
	if (ignore === ignoringMouse) return;
	ignoringMouse = ignore;
	window.setIgnoreMouseEvents(ignore, { forward: true });
	log("hit-test", { ignore, surface: hitSurface !== null, dragActive, panelOpen, menuOpen });
}, 33);
ipcMain.on("peli:trace-menu", (_event, data) => log("menu:metrics", data ?? {}));
ipcMain.on("peli:set-size", (_event, size) => resizePet(size));
ipcMain.on("peli:toggle-panel", (_event, open) => setPanel(open, false));
ipcMain.on("peli:hide", () => { window?.hide(); refreshTray(); });
ipcMain.on("peli:close", () => { quitting = true; app.quit(); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance", () => window?.showInactive());
	app.on("window-all-closed", () => {});
	app.whenReady().then(createPet).catch((error) => { console.error(error); app.exit(1); });
}
