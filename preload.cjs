const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, listener) {
	const handler = (_event, value) => listener(value);
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("peliDesktop", {
	dragTo: (x, y) => ipcRenderer.send("peli:drag", { x, y }),
	togglePanel: (open) => ipcRenderer.send("peli:toggle-panel", Boolean(open)),
	hide: () => ipcRenderer.send("peli:hide"),
	close: () => ipcRenderer.send("peli:close"),
	answerApproval: (eventId, value) => ipcRenderer.invoke("peli:answer-approval", eventId, value),
	setMenuOpen: (open) => ipcRenderer.send("peli:menu-open", Boolean(open)),
	onDismissMenu: (listener) => subscribe("peli:dismiss-menu", listener),
	setSize: (size) => ipcRenderer.send("peli:set-size", size),
	onSize: (listener) => subscribe("peli:size", listener),
	requestPanelLayout: (open, height) => ipcRenderer.send("peli:panel-layout", { open: Boolean(open), height }),
	requestMenuLayout: (open, width) => ipcRenderer.send("peli:menu-layout", { open: Boolean(open), width }),
	requestBubbleLayout: (open, height) => ipcRenderer.send("peli:bubble-layout", { open: Boolean(open), height }),
	onBubbleMax: (listener) => subscribe("peli:bubble-max", listener),
	onAlerts: (listener) => subscribe("peli:alerts", listener),
	dismissAlert: (sessionId) => ipcRenderer.send("peli:dismiss-alert", { sessionId }),
	setHitMask: (mask) => ipcRenderer.send("peli:hit-mask", mask),
	setDragActive: (active) => ipcRenderer.send("peli:drag-active", { active: Boolean(active) }),
	traceMenu: (data) => ipcRenderer.send("peli:trace-menu", data),
	onRecentSessions: (listener) => subscribe("peli:recent-sessions", listener),
	openSession: (sessionId) => ipcRenderer.invoke("peli:open-session", sessionId),
	onAgentState: (listener) => subscribe("peli:agent-state", listener),
	onApprovals: (listener) => subscribe("peli:approvals", listener),
	onAttention: (listener) => subscribe("peli:attention", listener),
	onDshConnection: (listener) => subscribe("peli:dsh-connection", listener),
	onPanel: (listener) => subscribe("peli:panel", listener),
	onDesktopState: (listener) => subscribe("peli:desktop-state", listener),
});
