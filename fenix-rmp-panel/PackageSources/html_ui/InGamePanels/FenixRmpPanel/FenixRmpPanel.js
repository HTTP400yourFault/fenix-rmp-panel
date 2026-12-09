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
			} else {
				status("STBY set to " + fmt(got) + note + ". Press + to swap.", "ok");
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
		if (e.keyCode >= 96 && e.keyCode <= 105) return String(e.keyCode - 96); // Coherent fallback
		return e.key;
	}

	function onKey(e) {
		const k = keyOf(e);
		let handled = true;

		if (/^[0-9]$/.test(k)) {
			if (normalizedDigits(state.entry + k).length <= 6) state.entry += k;
		} else if (k === "." || k === "Decimal") {
			if (!state.entry.includes(".")) state.entry += ".";
		} else if (k === "Backspace") {
			state.entry = state.entry.slice(0, -1);
		} else if (k === "-" || k === "Subtract" || k === "Delete" || k === "Escape") {
			state.entry = "";
		} else if (k === "Enter") {
			load(false);
		} else if (k === "+" || k === "Add") {
			if (!state.busy) transfer().then(() => status("Swapped", "ok"));
		} else if (k === "*" || k === "Multiply") {
			load(true);
		} else if (k === "/" || k === "Divide") {
			selectRmp(state.rmp === 1 ? 2 : 1);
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
		};

		// Focus the hidden input on click (not mousedown) so the frame's
		// own drag/resize handling is never interfered with.
		ui.root.addEventListener("click", focusField);
		ui.kbd.addEventListener("keydown", onKey);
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
		bound = true;
	}

	function unhideFrame() {
		const frame = document.getElementById("FenixRmpPanel");
		if (frame && frame.classList.contains("hide")) {
			frame.classList.remove("hide");
			frame.classList.remove("panelInvisible");
		}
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
		// MSFS 2024 adds a "hide" class to custom toolbar panels, and while
		// "panelInvisible" is also present the window can't be dragged.
		// Strip both, but only when "hide" is there (FS2020 behavior unchanged).
		// The sim may add "hide" slightly after load, so check a few times.
		[0, 250, 1000].forEach((ms) => setTimeout(unhideFrame, ms));
		renderEntry();
		poll();
		if (!pollTimer) pollTimer = setInterval(poll, CFG.POLL_MS);
	}

	function stop() {
		if (pollTimer) clearInterval(pollTimer);
		pollTimer = null;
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
