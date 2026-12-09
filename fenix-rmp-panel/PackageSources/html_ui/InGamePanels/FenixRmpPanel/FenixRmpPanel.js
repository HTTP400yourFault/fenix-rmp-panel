/*
 * Fenix A320 RMP toolbar panel
 *
 * Tunes the Fenix RMP standby frequency by "turning" its knobs through LVars,
 * reading back the standby display after every step, then presses the
 * transfer key. Standard COM_* SimConnect events are not used because the
 * Fenix does not reliably honour them.
 *
 * LVars (community-reported; verify in Dev Mode for your Fenix version):
 *   L:E_PED_RMP#_OUTER   MHz knob counter (+1 / -1 per detent)
 *   L:E_PED_RMP#_INNER   kHz knob counter
 *   L:N_PED_RMP#_STDBY   standby readout
 *   L:N_PED_RMP#_ACTIVE  active readout
 *   L:S_PED_RMP#_XFER    transfer key (+2 = one press)
 */
(function () {
	"use strict";

	const CFG = {
		POLL_MS: 150,          // display refresh
		STEP_DELAY_MS: 35,     // pause between knob detents
		MAX_STEPS: 250,        // safety cap per knob
		STALL_STEPS: 4,        // readback unchanged this many steps = error
		JUMP_FRACTION: 0.75,   // share of the remaining distance to cover in one write
		MAX_JUMP: 50,          // never move a knob more than this many detents in one write
		SETTLE_POLL_MS: 10,    // how often to re-read the STBY display while it is moving
		SETTLE_STABLE_MS: 40,  // display unchanged this long = the Fenix has finished applying
		FIRST_CHANGE_MS: 150,  // no change at all within this = the write had no effect
		SETTLE_MAX_MS: 2000,   // hard cap per write
		HOTKEY_EVENT: "ATC_MENU_9", // sim key event that shows/hides the panel (bind a key to it in Controls)
		AUTO_HIDE_MS: 900,     // pause after Load + Swap before the panel hides itself
		XFER_INCREMENT: 2,     // how much to add to S_PED_RMP#_XFER per press
		MIN_KHZ: 118000,
		MAX_KHZ: 136990,
	};

	const state = { rmp: 1, entry: "", busy: false };
	const dir = { OUTER: 1, INNER: 1 };   // flips automatically if a knob runs backwards
	// null = not tested yet, true = Fenix applies multi-detent writes, false = one detent per write
	const jumpOK = { OUTER: null, INNER: null };

	// ---------- Sim access ----------
	const lv = (name) => "L:" + name.replace("#", String(state.rmp));
	const get = (name) => Number(SimVar.GetSimVarValue(lv(name), "number")) || 0;
	const set = (name, v) => SimVar.SetSimVarValue(lv(name), "number", v);
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

	// The Fenix readout unit isn't documented; accept MHz, kHz or Hz.
	function toKhz(v) {
		if (!v) return 0;
		if (v > 1e7) return Math.round(v / 1000);   // Hz   (124350000)
		if (v > 1e4) return Math.round(v);          // kHz  (124350)
		return Math.round(v * 1000);                // MHz  (124.35)
	}
	const fmt = (khz) => (khz ? (khz / 1000).toFixed(3) : "---.---");

	// ---------- Entry parsing ----------
	// "12435" -> 124350, "2435" -> 124350 (leading 1 optional), "124.3" -> 124300
	function normalizedDigits(raw) {
		let s = raw;
		if (s.includes(".")) {
			const [a, b = ""] = s.split(".");
			s = a.padStart(3, "1").slice(-3) + b;   // explicit MHz part
		}
		if (s.length && s[0] !== "1") s = "1" + s;
		return s.replace(/\D/g, "").slice(0, 6);
	}

	function parseEntry(raw) {
		const d = normalizedDigits(raw);
		if (d.length < 3) return null;
		const khz = Number(d.slice(0, 3)) * 1000 + Number(d.slice(3).padEnd(3, "0"));
		return khz >= CFG.MIN_KHZ && khz <= CFG.MAX_KHZ ? khz : null;
	}

	// ---------- Knob driving ----------
	// After a knob write, wait until the Fenix has finished applying it.
	// The Fenix can apply a multi-detent write over several frames, so a
	// fixed delay can read the display mid-move. Returns the settled value.
	async function settle(before, multi) {
		let last = before;
		let changed = false;
		let stableFor = 0;
		for (let t = 0; t < CFG.SETTLE_MAX_MS; t += CFG.SETTLE_POLL_MS) {
			await sleep(CFG.SETTLE_POLL_MS);
			const v = toKhz(get("N_PED_RMP#_STDBY"));
			if (v !== last) {
				changed = true;
				stableFor = 0;
				last = v;
				if (!multi) break;   // a single detent is done as soon as it shows
			} else {
				stableFor += CFG.SETTLE_POLL_MS;
				if (changed && stableFor >= CFG.SETTLE_STABLE_MS) break;
				if (!changed && t >= CFG.FIRST_CHANGE_MS) break;
			}
		}
		return last;
	}

	// Turns one RMP knob toward the target. After the first detent it learns
	// how far one detent moves the display, then jumps most of the remaining
	// distance in a single write (75% so it never overshoots far or wraps),
	// and finishes with single detents. If the Fenix only honours one detent
	// per write, this degrades gracefully to the old one-at-a-time behaviour.
	async function driveKnob(knob, part, targetKhz) {
		const knobVar = "E_PED_RMP#_" + knob;
		let prevDiff = null;
		let prevCur = null;
		let lastN = 1;
		let perDetent = null;
		let stall = 0;

		for (let i = 0; i < CFG.MAX_STEPS; i++) {
			const cur = toKhz(get("N_PED_RMP#_STDBY"));
			const diff = part(targetKhz) - part(cur);
			if (diff === 0) return;

			if (prevDiff !== null) {
				const moved = Math.abs(part(cur) - part(prevCur));
				if (lastN === 1) {
					// Learn the size of one detent only from single-detent writes
					if (moved > 0) perDetent = moved;
				} else if (perDetent && moved < perDetent * lastN * 0.5) {
					// A jump moved far less than expected: Fenix applies one detent per write
					jumpOK[knob] = false;
				} else if (moved > 0) {
					jumpOK[knob] = true;
				}

				if (Math.sign(diff) !== Math.sign(prevDiff)) {
					// Crossed the target with a single detent: 8.33 kHz grid skipped it,
					// so this is the closest channel. After a jump, just come back.
					if (lastN === 1) return;
				} else if (Math.abs(diff) > Math.abs(prevDiff)) {
					dir[knob] = -dir[knob];   // this knob counts the other way
					perDetent = null;
				}
			}

			stall = cur === prevCur ? stall + 1 : 0;
			if (stall >= CFG.STALL_STEPS) {
				throw new Error("RMP not responding to " + knob + " knob. Check LVar names / RMP power.");
			}

			let n = 1;
			if (perDetent && jumpOK[knob] !== false) {
				n = Math.floor((Math.abs(diff) / perDetent) * CFG.JUMP_FRACTION);
				n = Math.min(CFG.MAX_JUMP, Math.max(1, n));
			}

			prevDiff = diff;
			prevCur = cur;
			lastN = n;
			await set(knobVar, get(knobVar) + Math.sign(diff) * dir[knob] * n);
			await settle(cur, n > 1);
		}
		throw new Error(knob + " knob: step limit reached.");
	}

	async function tuneStandby(targetKhz) {
		await driveKnob("OUTER", (f) => Math.floor(f / 1000), targetKhz);  // MHz
		await driveKnob("INNER", (f) => f % 1000, targetKhz);              // kHz
		return toKhz(get("N_PED_RMP#_STDBY"));
	}

	async function transfer() {
		await set("S_PED_RMP#_XFER", get("S_PED_RMP#_XFER") + CFG.XFER_INCREMENT);
		flash(ui.xfer);
	}

	// ---------- Actions ----------
	async function load(andSwap) {
		if (state.busy) return;
		const khz = parseEntry(state.entry);
		if (khz === null) {
			ui.entry.classList.add("invalid");
			status("Enter a frequency between 118.000 and 136.990", "err");
			return;
		}
		setBusy(true);
		status("Tuning STBY to " + fmt(khz) + "…", "busy");
		try {
			const got = await tuneStandby(khz);
			const note = got === khz ? "" : " (closest channel)";
			if (andSwap) {
				await sleep(80);
				await transfer();
				status("Active " + fmt(got) + note, "ok");
				// Frequency is now active: hide the panel after a short pause
				setTimeout(() => setHidden(true), CFG.AUTO_HIDE_MS);
			} else {
				status("STBY set to " + fmt(got) + note + ". Press " + keyLabel(keys.swap) + " to swap.", "ok");
			}
			state.entry = "";
			renderEntry();
		} catch (e) {
			status(e.message, "err");
		} finally {
			setBusy(false);
		}
	}

	function selectRmp(n) {
		state.rmp = n;
		ui.seg.querySelectorAll(".seg").forEach((b) => {
			const on = Number(b.dataset.rmp) === n;
			b.classList.toggle("on", on);
			if (b.parentElement) b.parentElement.classList.toggle("lit", on);   // green indicator triangle
		});
		status("RMP " + n + " selected", "");
	}

	// ---------- Keyboard ----------
	// Physical numpad keys, independent of Num Lock
	// (Num Lock off turns Numpad1 into "End" and NumpadDecimal into "Delete")
	const NUMPAD = {
		Numpad0: "0", Numpad1: "1", Numpad2: "2", Numpad3: "3", Numpad4: "4",
		Numpad5: "5", Numpad6: "6", Numpad7: "7", Numpad8: "8", Numpad9: "9",
		NumpadDecimal: ".", NumpadEnter: "Enter", NumpadAdd: "+",
		NumpadSubtract: "-", NumpadMultiply: "*", NumpadDivide: "/",
	};

	function keyOf(e) {
		if (e.code && NUMPAD[e.code]) return NUMPAD[e.code];
		if (!e.key && (e.keyCode === 13 || e.which === 13)) return "Enter";
		if (e.keyCode >= 96 && e.keyCode <= 105) return String(e.keyCode - 96); // Coherent fallback
		return e.key;
	}

	// ---------- Key bindings (user-configurable, persisted) ----------
	const KEYS_STORE = "FENIX_RMP_PANEL_KEYS";
	const DEFAULT_KEYS = { load: "*", swap: "s", both: "Enter", clear: "-", rmp: "/" };
	const ACTIONS = [
		["load", "load"],
		["swap", "swap"],
		["both", "both"],
		["clear", "clear"],
		["rmp", "RMP"],
	];
	// Digits, "." and Backspace are for typing; Esc always clears / cancels
	const RESERVED = /^([0-9.]|Backspace|Escape|Tab)$/;
	const MODIFIERS = /^(Shift|Control|Alt|Meta|AltGraph|CapsLock|NumLock|OS)$/;
	let keys = loadKeys();
	let capturing = null;   // action waiting for its new key

	function readStore(k) {
		try {
			if (typeof GetStoredData === "function") return GetStoredData(k);
			return window.localStorage ? window.localStorage.getItem(k) : null;
		} catch (e) { return null; }
	}
	function writeStore(k, v) {
		try {
			if (typeof SetStoredData === "function") SetStoredData(k, v);
			else if (window.localStorage) window.localStorage.setItem(k, v);
		} catch (e) { /* storage unavailable: binding lasts until the panel reloads */ }
	}
	function loadKeys() {
		const raw = readStore(KEYS_STORE);
		if (raw) {
			try {
				const saved = JSON.parse(raw);
				const out = Object.assign({}, DEFAULT_KEYS);
				Object.keys(out).forEach((a) => { if (typeof saved[a] === "string" && saved[a]) out[a] = saved[a]; });
				return out;
			} catch (e) { /* corrupt value: fall back to defaults */ }
		}
		return Object.assign({}, DEFAULT_KEYS);
	}
	function saveKeys() { writeStore(KEYS_STORE, JSON.stringify(keys)); }

	function keyLabel(k) {
		if (k === " ") return "Space";
		if (k.length === 1) return k.toUpperCase();
		return k.replace(/^Arrow/, "");
	}

	function renderKeys() {
		if (!ui.keys) return;
		const html = ACTIONS.map(([a, label]) => {
			const cls = capturing === a ? "hint capturing" : "hint";
			const kb = capturing === a ? "press key" : keyLabel(keys[a]);
			return '<span class="' + cls + '" data-action="' + a + '" title="Click to change this key"><kbd>' + kb + "</kbd> " + label + "</span>";
		}).join("");
		const custom = ACTIONS.some(([a]) => keys[a] !== DEFAULT_KEYS[a]);
		ui.keys.innerHTML = html + (custom ? '<span class="rmp-reset" data-reset="1" title="Restore default keys">reset</span>' : "");
	}

	function startCapture(action) {
		capturing = action;
		renderKeys();
		status("Press the new key for \"" + action + "\" (Esc to cancel)", "busy");
		focusField();
	}

	function handleCapture(k) {
		if (MODIFIERS.test(k)) return;   // wait for a real key
		const a = capturing;
		capturing = null;
		if (k === "Escape") {
			status("Key change canceled", "");
		} else if (RESERVED.test(k)) {
			status(keyLabel(k) + " is reserved for typing frequencies", "err");
		} else {
			const other = Object.keys(keys).find((x) => x !== a && keys[x] === k);
			if (other) keys[other] = keys[a];   // swap so no key does two things
			keys[a] = k;
			saveKeys();
			status(keyLabel(k) + " now does \"" + a + "\"" + (other ? " (swapped with " + other + ")" : ""), "ok");
		}
		renderKeys();
	}

	function resetKeys() {
		capturing = null;
		keys = Object.assign({}, DEFAULT_KEYS);
		saveKeys();
		renderKeys();
		status("Keys reset to defaults", "ok");
	}

	function runAction(action) {
		if (action === "load") load(false);
		else if (action === "both") load(true);
		else if (action === "swap") { if (!state.busy) transfer().then(() => status("Swapped", "ok")); }
		else if (action === "clear") state.entry = "";
		else if (action === "rmp") selectRmp(state.rmp === 1 ? 2 : 1);
	}

	function normKey(e) {
		const k = keyOf(e) || "";
		return k.length === 1 ? k.toLowerCase() : k;   // letter bindings ignore Shift / Caps Lock
	}

	// Inside the sim's text field Enter may never arrive as keydown (the sim
	// treats it as "finish editing"). For Enter only, accept keypress / keyup
	// as a fallback, making sure each physical press is handled exactly once.
	// Other keys stay keydown-only so a key-up from the show/hide hotkey can't
	// trigger an action when the panel appears.
	let enterDown = false;
	let enterPress = false;
	function onKeyDown(e) {
		if (normKey(e) === "Enter") enterDown = true;
		onKey(e);
	}
	function onKeyPress(e) {
		if (normKey(e) !== "Enter" || enterDown) return;
		enterPress = true;
		onKey(e);
	}
	function onKeyUp(e) {
		if (normKey(e) !== "Enter") return;
		if (!enterDown && !enterPress) onKey(e);
		enterDown = false;
		enterPress = false;
	}

	function onKey(e) {
		const k = normKey(e);

		if (capturing) {
			e.preventDefault();
			e.stopPropagation();
			handleCapture(k);
			return;
		}

		let handled = true;
		const action = Object.keys(keys).find((a) => keys[a] === k);

		if (/^[0-9]$/.test(k)) {
			if (normalizedDigits(state.entry + k).length <= 6) state.entry += k;
		} else if (k === ".") {
			if (!state.entry.includes(".")) state.entry += ".";
		} else if (k === "Backspace") {
			state.entry = state.entry.slice(0, -1);
		} else if (k === "Escape") {
			state.entry = "";
		} else if (action) {
			runAction(action);
		} else {
			handled = false;
		}

		if (handled) {
			e.preventDefault();
			e.stopPropagation();
			ui.entry.classList.remove("invalid");
			renderEntry();
		}
	}

	// Tell the sim to stop processing keys while our field has focus
	function focusField() {
		ui.kbd.focus();
	}
	function onFocus() {
		ui.root.classList.add("focused");
		if (window.Coherent) Coherent.trigger("FOCUS_INPUT_FIELD");
	}
	function onBlur() {
		ui.root.classList.remove("focused");
		if (window.Coherent) Coherent.trigger("UNFOCUS_INPUT_FIELD");
	}

	// ---------- Rendering ----------
	let ui = {};

	function renderEntry() {
		const d = normalizedDigits(state.entry);
		const html = (d.padEnd(6, "_").slice(0, 3) + "." + d.padEnd(6, "_").slice(3))
			.split("")
			.map((c) => (c === "_" ? '<span class="ph">_</span>' : c))
			.join("");
		ui.entryDigits.innerHTML = html;
	}

	function poll() {
		const act = toKhz(get("N_PED_RMP#_ACTIVE"));
		const stb = toKhz(get("N_PED_RMP#_STDBY"));
		ui.active.textContent = fmt(act);
		ui.stby.textContent = fmt(stb);
		const live = act > 0 || stb > 0;
		ui.link.classList.toggle("live", live);
		ui.linkText.textContent = live ? "LINKED" : "NO DATA";
	}

	function status(msg, cls) {
		ui.status.textContent = msg;
		ui.status.className = "rmp-status" + (cls ? " " + cls : "");
	}

	function setBusy(b) {
		state.busy = b;
		[ui.load, ui.loadx, ui.xfer].forEach((el) => el.classList.toggle("disabled", b));
	}

	function flash(el) {
		el.classList.add("flash");
		setTimeout(() => el.classList.remove("flash"), 180);
	}

	// ---------- Lifecycle ----------
	let pollTimer = null;
	let bound = false;

	function bind() {
		const $ = (id) => document.getElementById(id);
		ui = {
			root: $("rmp-root"),
			kbd: $("rmp-kbd"),
			seg: $("rmp-seg"),
			link: $("rmp-link"),
			linkText: $("rmp-link-text"),
			active: $("rmp-active"),
			stby: $("rmp-stby"),
			entry: $("rmp-entry"),
			entryDigits: $("rmp-entry-digits"),
			status: $("rmp-status"),
			load: $("rmp-load"),
			loadx: $("rmp-loadx"),
			clr: $("rmp-clr"),
			xfer: $("rmp-xfer"),
			keys: $("rmp-keys"),
		};

		// Focus the hidden input on click (not mousedown) so the frame's
		// own drag/resize handling is never interfered with.
		ui.root.addEventListener("click", focusField);
		ui.kbd.addEventListener("keydown", onKeyDown);
		ui.kbd.addEventListener("keypress", onKeyPress);
		ui.kbd.addEventListener("keyup", onKeyUp);
		ui.kbd.addEventListener("focus", onFocus);
		ui.kbd.addEventListener("blur", onBlur);

		const btn = (el, fn) => el.addEventListener("click", (e) => { e.stopPropagation(); fn(); focusField(); });
		btn(ui.load, () => load(false));
		btn(ui.loadx, () => load(true));
		btn(ui.clr, () => { state.entry = ""; renderEntry(); });
		btn(ui.xfer, () => { if (!state.busy) transfer().then(() => status("Swapped", "ok")); });
		ui.seg.querySelectorAll(".seg").forEach((b) =>
			btn(b, () => selectRmp(Number(b.dataset.rmp)))
		);
		ui.keys.addEventListener("click", (e) => {
			e.stopPropagation();
			let t = e.target;   // walk up by hand: the sim's browser may lack Element.closest
			while (t && t !== ui.keys && !(t.dataset && (t.dataset.action || t.dataset.reset))) t = t.parentNode;
			if (t === ui.keys) t = null;
			if (!t) { focusField(); return; }
			if (t.dataset.reset) resetKeys();
			else startCapture(t.dataset.action);
			focusField();
		});
		renderKeys();
		bound = true;
	}

	// ---------- Hotkey show/hide ----------
	// Same approach as other MSFS toolbar panels: while the panel is open,
	// intercept one sim key event and use it to show/hide the panel. The
	// panel never closes, it is just made invisible and click-through.
	let keyListener = null;

	function frameEl() { return document.getElementById("FenixRmpPanel"); }

	function setHidden(hide) {
		const f = frameEl();
		if (!f) return;
		f.classList.toggle("rmpHotkeyHidden", hide);
		if (hide) {
			if (ui.kbd) ui.kbd.blur();   // give the keyboard back to the sim
		} else {
			state.entry = "";
			renderEntry();
			status("Type a frequency. Leading 1 is optional.", "");
			setTimeout(focusField, 0);    // ready to type straight away
		}
	}

	function onKeyIntercepted(name) {
		if (name !== CFG.HOTKEY_EVENT) return;
		const f = frameEl();
		const hidden = f ? f.classList.contains("rmpHotkeyHidden") : false;
		setHidden(!hidden);   // toggle
	}

	function registerHotkey() {
		if (keyListener || typeof RegisterViewListener !== "function") return;
		try {
			keyListener = RegisterViewListener("JS_LISTENER_KEYEVENT", () => {
				Coherent.call("INTERCEPT_KEY_EVENT", CFG.HOTKEY_EVENT, 1);
				keyListener.on("keyIntercepted", onKeyIntercepted);
			});
		} catch (e) {
			keyListener = null;   // hotkey unavailable; toolbar button still works
		}
	}

	function unregisterHotkey() {
		if (!keyListener) return;
		try {
			if (typeof keyListener.unregister === "function") keyListener.unregister();
		} catch (e) { /* ignore */ }
		keyListener = null;
	}

	function start() {
		if (!document.getElementById("rmp-root") || !window.SimVar) {
			setTimeout(start, 100);
			return;
		}
		if (!bound) {
			bind();
			selectRmp(state.rmp);
			status("Type a frequency. Leading 1 is optional.", "");
		}
		const f = frameEl();
		if (f) f.classList.remove("rmpHotkeyHidden");   // opening from the toolbar always shows it
		registerHotkey();
		renderEntry();
		poll();
		if (!pollTimer) pollTimer = setInterval(poll, CFG.POLL_MS);
	}

	function stop() {
		if (pollTimer) clearInterval(pollTimer);
		pollTimer = null;
		if (capturing) { capturing = null; renderKeys(); }
		unregisterHotkey();
		if (ui.kbd) ui.kbd.blur();   // hand the keyboard back to the sim
	}

	// The sim opens/closes toolbar panels through this custom element.
	const Base = typeof TemplateElement !== "undefined" ? TemplateElement : HTMLElement;
	class IngamePanelFenixRmp extends Base {
		connectedCallback() {
			if (super.connectedCallback) super.connectedCallback();
			start();
		}
		disconnectedCallback() {
			stop();
			if (super.disconnectedCallback) super.disconnectedCallback();
		}
	}
	if (!customElements.get("ingamepanel-fenixrmp")) {
		customElements.define("ingamepanel-fenixrmp", IngamePanelFenixRmp);
	}

	// Exposed for the browser preview only
	window.__fenixRmp = { state, parseEntry, normalizedDigits, renderEntry: () => renderEntry() };
})();
