/**
 * Launch-at-login support for Peli on macOS.
 *
 * `app.setLoginItemSettings` registers the running bundle, which is wrong while
 * the pet runs unpackaged (it would launch a bare Electron with no app path).
 * A user LaunchAgent points at the exact interpreter and app directory instead,
 * so it behaves the same in development and after packaging.
 */
const { execFile } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdir, rename, rm, writeFile } = require("node:fs/promises");
const { join } = require("node:path");

const LABEL = "com.peli.desktoppet";

/** @returns {string} absolute path of the LaunchAgent plist for this user. */
function plistPath(home) {
	return join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
}

/** @returns {boolean} whether the login item is currently installed. */
function isEnabled(home) {
	return existsSync(plistPath(home));
}

/** @returns {string} the plist XML for the given interpreter and app directory. */
function plistBody(program, appPath) {
	const arguments_ = [program, ...(appPath ? [appPath] : [])]
		.map((value) => `    <string>${escapeXml(value)}</string>`)
		.join("\n");
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		`  <key>Label</key>`,
		`  <string>${LABEL}</string>`,
		`  <key>ProgramArguments</key>`,
		`  <array>`,
		arguments_,
		`  </array>`,
		`  <key>RunAtLoad</key>`,
		`  <true/>`,
		`  <key>ProcessType</key>`,
		`  <string>Interactive</string>`,
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

function escapeXml(value) {
	return String(value).replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

function launchctl(...args) {
	return new Promise((resolve) => execFile("launchctl", args, () => resolve()));
}

/**
 * Install or remove the login item.
 *
 * The plist is written to a temp name first so a half-written file can never be
 * loaded by launchd.
 *
 * @returns {Promise<{ enabled: boolean }>} the resulting state.
 */
async function setEnabled(home, enabled, program, appPath) {
	const path = plistPath(home);
	if (!enabled) {
		await launchctl("unload", path);
		await rm(path, { force: true });
		return { enabled: false };
	}
	await mkdir(join(home, "Library", "LaunchAgents"), { recursive: true });
	const temporary = `${path}.tmp`;
	await writeFile(temporary, plistBody(program, appPath), "utf8");
	await rename(temporary, path);
	await launchctl("unload", path);
	await launchctl("load", path);
	return { enabled: true };
}

module.exports = { LABEL, plistPath, isEnabled, plistBody, setEnabled };
