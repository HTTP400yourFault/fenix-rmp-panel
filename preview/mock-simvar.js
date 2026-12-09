// Browser-only stand-in for the Fenix RMP. Knob counters move the standby
// frequency the way a real RMP does: OUTER = 1 MHz per detent (wraps 118-136),
// INNER = 5 kHz per detent (wraps within the MHz, 8.33-style channel grid).
(function () {
	const KHZ_CHANNELS = [];
	const KHZ_STEP = window.__mockKhzStep || 5;
	for (let k = 0; k < 1000; k += KHZ_STEP) KHZ_CHANNELS.push(k);
	// __mockSingleDetent: behave like an encoder that only applies one detent per write
	const clamp = (d) => (window.__mockSingleDetent ? Math.sign(d) : d);

	const rmps = {
		1: { active: 122800, stby: 121500, outer: 0, inner: 0, xfer: 0 },
		2: { active: 131725, stby: 118700, outer: 0, inner: 0, xfer: 0 },
	};
	window.__mockLog = [];
	const pending = { 1: { outer: 0, inner: 0 }, 2: { outer: 0, inner: 0 } };
	if (window.__mockFrameApply) {
		setInterval(() => {
			for (const n of [1, 2]) {
				const q = pending[n], r = rmps[n];
				if (q.outer) { const d = Math.sign(q.outer); applyOuter(r, d); q.outer -= d; }
				else if (q.inner) { const d = Math.sign(q.inner); applyInner(r, d); q.inner -= d; }
			}
		}, 16);
	}

	function applyOuter(r, delta) {
		let mhz = Math.floor(r.stby / 1000) + delta;
		if (mhz > 136) mhz = 118;
		if (mhz < 118) mhz = 136;
		r.stby = mhz * 1000 + (r.stby % 1000);
	}
	function applyInner(r, delta) {
		const mhz = Math.floor(r.stby / 1000);
		let i = KHZ_CHANNELS.indexOf(r.stby % 1000) + delta;
		i = (i + KHZ_CHANNELS.length) % KHZ_CHANNELS.length;
		r.stby = mhz * 1000 + KHZ_CHANNELS[i];
	}

	function queue(name, key, delta) {
		const n = name.match(/RMP(\d)/)[1];
		pending[n][key] += delta;
	}
	function parse(name) {
		const m = name.match(/^L:([A-Z]_PED_RMP)(\d)_(\w+)$/);
		return m ? { r: rmps[m[2]], key: m[1] + "_" + m[3] } : null;
	}

	window.SimVar = {
		GetSimVarValue(name) {
			const p = parse(name);
			if (!p) return 0;
			switch (p.key) {
				case "N_PED_RMP_STDBY": return p.r.stby * 1000;   // report in Hz to exercise toKhz()
				case "N_PED_RMP_ACTIVE": return p.r.active * 1000;
				case "E_PED_RMP_OUTER": return p.r.outer;
				case "E_PED_RMP_INNER": return p.r.inner;
				case "S_PED_RMP_XFER": return p.r.xfer;
			}
			return 0;
		},
		SetSimVarValue(name, unit, v) {
			const p = parse(name);
			window.__mockLog.push(name + "=" + v);
			if (p) {
				switch (p.key) {
					case "E_PED_RMP_OUTER":
						if (window.__mockFrameApply) queue(name, "outer", v - p.r.outer);
						else applyOuter(p.r, clamp(v - p.r.outer));
						p.r.outer = v; break;
					case "E_PED_RMP_INNER":
						if (window.__mockFrameApply) queue(name, "inner", v - p.r.inner);
						else applyInner(p.r, clamp(v - p.r.inner));
						p.r.inner = v; break;
					case "S_PED_RMP_XFER":
						if (v - p.r.xfer >= 2) { const t = p.r.active; p.r.active = p.r.stby; p.r.stby = t; }
						p.r.xfer = v; break;
				}
			}
			return Promise.resolve();
		},
	};
	window.__mockRmps = rmps;

	// Stand-in for the sim's key-event listener: __fireKeyEvent("ATC_MENU_9")
	// behaves like pressing the key bound to that event while the sim has focus.
	const intercepted = new Set();
	const handlers = [];
	window.Coherent = window.Coherent || {
		call(name, ev) { if (name === "INTERCEPT_KEY_EVENT") intercepted.add(ev); return Promise.resolve(); },
		trigger() {},
	};
	window.RegisterViewListener = function (name, onReady) {
		const l = { on(ev, fn) { if (ev === "keyIntercepted") handlers.push(fn); }, unregister() { handlers.length = 0; } };
		setTimeout(onReady, 0);
		return l;
	};
	window.__fireKeyEvent = function (ev) {
		if (!intercepted.has(ev)) return false;
		handlers.forEach((fn) => fn(ev, 0, 0, 0));
		return true;
	};
})();
