import { VT, analyze } from "./sim.js";

const RANGES = {
  rb: [1e3, 20e6],
  r1: [1e3, 470e3],
  r2: [470, 220e3],
  rc: [100, 47e3],
  rs: [50, 100e3],
  vin: [0.001, 1],
};

const state = {
  polarity: "npn",
  bias: "fixed",
  vcc: 12,
  beta: 100,
  rb: 1e6,
  r1: 47e3,
  r2: 10e3,
  rc: 4700,
  re: 470,
  rs: 1000,
  vin: 0.01,
  bypass: false,
  preset: "centered",
  hot: null,
};

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
let view = null;
let topo = "";
let sweep = 0.08;
let raf = 0;

const $ = (id) => document.getElementById(id);

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

function logPos(value, min, max) {
  const v = clamp(value, min, max);
  return Math.round(1000 * (Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min)));
}
function posLog(pos, min, max) {
  const t = clamp(pos, 0, 1000) / 1000;
  return Math.exp(Math.log(min) + t * (Math.log(max) - Math.log(min)));
}
function reFromPos(pos) {
  if (pos < 28) return 0;
  return posLog((pos - 28) / 972 * 1000, 10, 10000);
}
function reToPos(re) {
  if (re < 5) return 0;
  return Math.round(28 + logPos(clamp(re, 10, 10000), 10, 10000) / 1000 * 972);
}

function sig(n, figs = 3) {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  const d = Math.floor(Math.log10(a));
  const p = figs - d - 1;
  const x = p >= 0 ? a.toFixed(p) : String(Math.round(a / 10 ** -p) * 10 ** -p);
  return sign + x;
}

function fmtEng(v, unit, figs = 3) {
  if (!Number.isFinite(v)) return "—";
  const sign = v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (a === 0) return `0 ${unit}`;
  const scales = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]];
  let scale = 1, pre = "";
  for (const [s, p] of scales) {
    if (a >= s * 0.9995) { scale = s; pre = p; break; }
  }
  return `${sign}${sig(a / scale, figs)} ${pre}${unit}`;
}
function fmtOhms(r) { return r < 0.5 ? "0 Ω" : fmtEng(r, "Ω"); }
function fmtV(v) {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const body = a >= 10 ? a.toFixed(2) : a >= 1 ? a.toFixed(2) : a.toFixed(3);
  return `${v < 0 ? "−" : ""}${body} V`;
}
function fmtA(v) { return fmtEng(v, "A"); }
function fmtAv(v) {
  if (!Number.isFinite(v) || Math.abs(v) < 0.005) return "0";
  const sign = v < 0 ? "−" : "";
  const a = Math.abs(v);
  const body = a >= 100 ? a.toFixed(0) : a >= 10 ? a.toFixed(1) : a.toFixed(2);
  return sign + body;
}
function typable(r) {
  if (r < 0.5) return "0";
  if (r >= 1e6) return `${sig(r / 1e6, 3)}M`;
  if (r >= 1e3) return `${sig(r / 1e3, 3)}k`;
  return sig(r, 3);
}

function parseOhms(s) {
  let t = String(s).trim().toLowerCase().replace(/ω|ohms?/g, "").replace(/\s+/g, "").replace(",", ".");
  if (!t) return null;
  let m = t.match(/^(\d+)([kmg])(\d+)$/);
  if (m) {
    const exp = { k: 1e3, m: 1e6, g: 1e9 }[m[2]];
    return (Number(m[1]) + Number(m[3]) / 10 ** m[3].length) * exp;
  }
  m = t.match(/^(\d*\.?\d+)([kmg])?$/);
  if (m && m[1] !== "" && m[1] !== ".") {
    const exp = { k: 1e3, m: 1e6, g: 1e9 }[m[2]] || 1;
    return Number(m[1]) * exp;
  }
  m = t.match(/^(\d*\.?\d+)r$/);
  if (m) return Number(m[1]);
  return null;
}

function applyPreset(id) {
  const s = state;
  const common = { vcc: 12, beta: 100, rs: 1000 };
  if (id === "centered") {
    Object.assign(s, common, s.bias === "fixed"
      ? { rb: 1e6, rc: 4700, re: 470, vin: 0.01, bypass: false }
      : s.polarity === "npn"
        ? { r1: 47e3, r2: 10e3, rc: 4700, re: 1000, vin: 0.02, bypass: false }
        : { r1: 10e3, r2: 47e3, rc: 4700, re: 1000, vin: 0.02, bypass: false });
  } else if (id === "zero") {
    applyPreset("centered");
    s.re = 0;
    s.bypass = false;
    s.vin = s.bias === "fixed" ? 0.004 : 0.01;
  } else if (id === "heavy") {
    applyPreset("centered");
    s.re = 2200;
    s.bypass = false;
    s.vin = 0.05;
  } else if (id === "saturated") {
    Object.assign(s, common, s.bias === "fixed"
      ? { rb: 22e3, rc: 4700, re: 100, vin: 0.01, bypass: false }
      : s.polarity === "npn"
        ? { r1: 12e3, r2: 18e3, rc: 6800, re: 100, vin: 0.01, bypass: false }
        : { r1: 18e3, r2: 12e3, rc: 6800, re: 100, vin: 0.01, bypass: false });
  } else if (id === "starved") {
    Object.assign(s, common, s.bias === "fixed"
      ? { rb: 20e6, rc: 4700, re: 470, vin: 0.01, bypass: false }
      : s.polarity === "npn"
        ? { r1: 180e3, r2: 2.2e3, rc: 4700, re: 1000, vin: 0.01, bypass: false }
        : { r1: 2.2e3, r2: 180e3, rc: 4700, re: 1000, vin: 0.01, bypass: false });
  } else if (id === "bypassed") {
    applyPreset("centered");
    if (s.re < 1) s.re = s.bias === "fixed" ? 470 : 1000;
    s.bypass = true;
    s.vin = 0.03;
  }
  s.preset = id;
}

function bindEvents() {
  $("pol-npn").onclick = () => setPolarity("npn");
  $("pol-pnp").onclick = () => setPolarity("pnp");
  $("bias-fixed").onclick = () => setBias("fixed");
  $("bias-divider").onclick = () => setBias("divider");
  $("swap").onclick = () => {
    const r1 = state.r1;
    state.r1 = state.r2;
    state.r2 = r1;
    state.preset = null;
    render();
  };
  $("bypass").onclick = () => {
    if (state.re < 0.5) return;
    state.bypass = !state.bypass;
    state.preset = null;
    render();
  };
  $("copy").onclick = copyReadout;
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.onclick = () => { applyPreset(btn.dataset.preset); render(true); };
  });

  bindLog("rb");
  bindLog("r1");
  bindLog("r2");
  bindLog("rc");
  bindLog("rs", "out-rs");
  bindLog("vin", "out-vin");
  bindRe();

  $("slider-vcc").addEventListener("input", () => {
    state.vcc = Number($("slider-vcc").value);
    state.preset = null;
    render();
  });
  $("slider-beta").addEventListener("input", () => {
    state.beta = Number($("slider-beta").value);
    state.preset = null;
    render();
  });

  document.querySelectorAll(".res").forEach((el) => {
    const key = el.dataset.res;
    const slider = el.querySelector('input[type="range"]');
    slider.addEventListener("pointerdown", () => { state.hot = key; paintHot(); });
    slider.addEventListener("focus", () => { state.hot = key; paintHot(); });
    slider.addEventListener("blur", () => { state.hot = null; paintHot(); });
  });
}

function bindLog(key, outId) {
  const slider = $(`slider-${key}`);
  const field = $(`field-${key}`);
  slider.addEventListener("input", () => {
    const [min, max] = RANGES[key];
    state[key] = posLog(Number(slider.value), min, max);
    state.preset = null;
    if (field && document.activeElement !== field) field.value = fmtOhms(state[key]);
    if (outId) $(outId).textContent = key === "vin" ? fmtV(state.vin) : fmtOhms(state.rs);
    render();
  });
  if (!field) return;
  field.addEventListener("focus", () => { field.value = typable(state[key]); field.select(); });
  field.addEventListener("blur", () => commitField(key));
  field.addEventListener("change", () => commitField(key));
  field.addEventListener("keydown", (e) => { if (e.key === "Enter") field.blur(); });
}

function bindRe() {
  const slider = $("slider-re");
  const field = $("field-re");
  slider.addEventListener("input", () => {
    state.re = reFromPos(Number(slider.value));
    if (state.re < 0.5) state.bypass = false;
    state.preset = null;
    if (document.activeElement !== field) field.value = fmtOhms(state.re);
    render();
  });
  field.addEventListener("focus", () => { field.value = typable(state.re); field.select(); });
  field.addEventListener("blur", () => commitField("re"));
  field.addEventListener("change", () => commitField("re"));
  field.addEventListener("keydown", (e) => { if (e.key === "Enter") field.blur(); });
}

function commitField(key) {
  const field = $(`field-${key}`);
  const n = parseOhms(field.value);
  if (n == null) { field.value = fmtOhms(state[key]); return; }
  if (key === "re") state.re = clamp(n, 0, 10000);
  else {
    const [min, max] = RANGES[key];
    state[key] = clamp(n, min, max);
  }
  if (state.re < 0.5) state.bypass = false;
  state.preset = null;
  field.value = fmtOhms(state[key]);
  render();
}

function setPolarity(polarity) {
  state.polarity = polarity;
  state.preset = null;
  render(true);
}
function setBias(bias) {
  state.bias = bias;
  state.preset = null;
  render(true);
}

function syncControls() {
  const divider = state.bias === "divider";
  $("wrap-rb").hidden = divider;
  $("wrap-r1").hidden = !divider;
  $("wrap-r2").hidden = !divider;
  $("swap").hidden = !divider;
  $("pol-npn").setAttribute("aria-pressed", String(state.polarity === "npn"));
  $("pol-pnp").setAttribute("aria-pressed", String(state.polarity === "pnp"));
  $("bias-fixed").setAttribute("aria-pressed", String(state.bias === "fixed"));
  $("bias-divider").setAttribute("aria-pressed", String(state.bias === "divider"));
  $("bypass").setAttribute("aria-pressed", String(state.bypass));
  $("bypass").disabled = state.re < 0.5;
  $("bypass-note").textContent = state.re < 0.5
    ? "No emitter resistor to bypass."
    : state.bypass
      ? "On. Re is still in the DC path. At 1 kHz it is out of the signal path."
      : "Off. Re sets both the DC current and the gain.";
  $("slider-vcc").value = String(state.vcc);
  $("slider-beta").value = String(state.beta);
  $("out-vcc").textContent = `${state.vcc} V`;
  $("out-beta").textContent = String(Math.round(state.beta));
  $("out-vin").textContent = fmtV(state.vin);
  $("out-rs").textContent = fmtOhms(state.rs);
  $("slider-rb").value = String(logPos(state.rb, ...RANGES.rb));
  $("slider-r1").value = String(logPos(state.r1, ...RANGES.r1));
  $("slider-r2").value = String(logPos(state.r2, ...RANGES.r2));
  $("slider-rc").value = String(logPos(state.rc, ...RANGES.rc));
  $("slider-rs").value = String(logPos(state.rs, ...RANGES.rs));
  $("slider-vin").value = String(logPos(state.vin, ...RANGES.vin));
  $("slider-re").value = String(reToPos(state.re));
  for (const key of ["rb", "r1", "r2", "rc", "re"]) {
    const field = $(`field-${key}`);
    if (document.activeElement !== field) field.value = fmtOhms(state[key]);
  }
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.preset === state.preset));
  });
  $("slider-rb").setAttribute("aria-valuetext", fmtOhms(state.rb));
  $("slider-rc").setAttribute("aria-valuetext", fmtOhms(state.rc));
  $("slider-re").setAttribute("aria-valuetext", fmtOhms(state.re));
  $("slider-r1").setAttribute("aria-valuetext", fmtOhms(state.r1));
  $("slider-r2").setAttribute("aria-valuetext", fmtOhms(state.r2));
}

function paintHot() {
  document.querySelectorAll(".res").forEach((el) => el.classList.toggle("is-hot", el.dataset.res === state.hot));
  document.querySelectorAll(".part").forEach((el) => el.classList.toggle("is-hot", el.dataset.part === state.hot));
}

function render(announce = false) {
  syncControls();
  view = analyze(state);
  const key = `${state.polarity}|${state.bias}|${state.bypass ? 1 : 0}|${state.re < 0.5 ? 0 : 1}`;
  if (key !== topo) {
    topo = key;
    $("schematic").innerHTML = schematic(state, view.q);
  }
  updateSchematic(view);
  paintHot();
  writeCopy(view);
  drawScope(view);
  if (reduced) drawLoad(0.25);
  if (announce) $("live").textContent = liveText(view);
}

function writeCopy(a) {
  const { p, q, ac } = a;
  const npn = p.polarity === "npn";
  const dev = npn ? "VCE" : "VEC";
  const regionName = q.region === "active"
    ? (q.qual === "starved" ? "Forward active, near cutoff" : q.qual === "near-sat" ? "Forward active, near saturation" : "Forward active")
    : q.region === "saturated" ? "Saturated" : "Cutoff";
  $("status").dataset.region = q.region === "active" && (q.qual === "starved" || q.qual === "near-sat") ? q.qual : q.region;
  $("status").innerHTML = `<strong>${regionName}</strong><span>${regionDetail(a)}</span>`;
  $("polarity-line").textContent = npn
    ? "NPN. Current enters the base and the collector. Conduction pulls the collector down."
    : "PNP. Current enters the emitter and leaves the base and collector. Conduction lifts the collector. The stage still inverts.";
  $("schematic-caption").textContent = p.bias === "fixed"
    ? "Single resistor from the rail (NPN) or to ground (PNP). The coupling capacitor keeps Rs out of the bias."
    : "R1 and R2 set the base. Swap them when you change polarity, or the tap sits on the wrong side of the junction.";

  const n = notes(a);
  $("note-rb").textContent = n.base;
  $("note-r1").textContent = n.r1;
  $("note-r2").textContent = n.r2;
  $("note-rc").textContent = n.collector;
  $("note-re").textContent = n.emitter;
  $("formula").textContent = n.formula;
  $("stability").textContent = n.stability;
  $("load-caption").textContent = n.load;
  $("scope-caption").textContent = "Two cycles of the source, and the collector voltage that results. 0 V and the supply stay on the graticule.";
  $("scope-meta").textContent = n.scope;

  const rows = [
    ["Region", regionName],
    ["Ib", fmtA(q.ib)],
    ["Ic", fmtA(q.ic)],
    ["Ie", fmtA(q.ie)],
    ["VBE", fmtV(q.vbe)],
    ["VB", fmtV(q.vb)],
    ["VC", fmtV(q.vc)],
    ["VE", fmtV(q.ve)],
    [dev, fmtV(q.vce)],
    ["Av source", ac.valid ? fmtAv(ac.avSource) : "0"],
    ["Av base", ac.valid ? fmtAv(ac.avBase) : "0"],
    ["Zin", fmtOhms(ac.zin)],
    ["re′", ac.valid ? fmtOhms(ac.rePrime) : "—"],
    ["gm", ac.valid ? fmtEng(ac.gm, "S") : "—"],
    ["VC rise", fmtV(ac.headUp || 0)],
    ["VC fall", fmtV(ac.headDown || 0)],
    ["Pd", fmtEng(q.pd, "W")],
    ["Ic at β/2", fmtA(a.qHalf.ic)],
  ];
  $("meters").innerHTML = rows.map(([k, v]) => `<div class="meter"><span>${k}</span><b>${v}</b></div>`).join("");
  $("meters").dataset.testid = "meters";
}

function regionDetail(a) {
  const { q, p } = a;
  const dev = p.polarity === "npn" ? "VCE" : "VEC";
  if (q.region === "cutoff") {
    return p.polarity === "npn"
      ? "The junction is not forward. The collector sits at the supply."
      : "The junction is not forward. The collector sits at ground.";
  }
  if (q.region === "saturated") {
    const forced = q.ib > 0 ? q.ic / q.ib : 0;
    return `${dev} is clamped at 0.2 V. Forced β is ${forced.toFixed(1)}, so more base current will not move the collector.`;
  }
  if (q.qual === "starved") {
    return `Ic is ${((q.ic / q.intercept) * 100).toFixed(0)}% of the load-line intercept. The stage is near cutoff.`;
  }
  if (q.qual === "near-sat") {
    return `Only ${fmtV(q.vce)} of ${dev} remains before the 0.2 V clamp.`;
  }
  return `${dev} is ${fmtV(q.vce)}, clear of cutoff and of the saturation clamp.`;
}

function notes(a) {
  const { p, q, ac, sens, qHalf, clipped } = a;
  const npn = p.polarity === "npn";
  const term = p.rb / (p.beta + 1);
  const base = npn
    ? `Feeds the base from the rail. Ib is ${fmtA(q.ib)}. Rb/(β+1) is ${fmtOhms(term)}, ${term > p.re ? "larger than Re, so Ic still tracks β." : "smaller than Re, so the emitter resistor is holding Ie."}`
    : `Returns the base to ground. Ib leaves the device and is ${fmtA(q.ib)}. Rb/(β+1) is ${fmtOhms(term)}, ${term > p.re ? "larger than Re, so Ic still tracks β." : "smaller than Re, so the emitter resistor is holding Ie."}`;
  const idiv = p.vcc / (p.r1 + p.r2);
  const stiff = q.ib > 1e-12 ? idiv / q.ib : Infinity;
  const r1 = `With R2, this sets the open-circuit base voltage to ${fmtV(q.vth)}. Divider current is ${fmtA(idiv)}${Number.isFinite(stiff) ? `, ${stiff.toFixed(0)}× Ib.` : "."} ${stiff > 10 ? "The tap is stiff." : "The tap sags once Ib is comparable to the divider current."}`;
  const r2 = npn
    ? "Raising R2 raises the tap, increases VBE room, and walks Ic up the load line."
    : "Raising R2 raises the tap toward the emitter rail, reduces VEB, and walks Ic down.";
  const drop = npn ? p.vcc - q.vc : q.vc;
  let collector = `Drops ${fmtV(Math.abs(p.rc * q.ic))} here, so the collector sits at ${fmtV(q.vc)}. `;
  if (ac.valid) {
    collector += `Gain from the source is ${fmtAv(ac.avSource)}. `;
    collector += npn
      ? "More Rc means more gain and less room before saturation."
      : "More Rc means more gain and less room before the collector rises into saturation.";
  } else if (q.region === "saturated") {
    collector += "The device is already against the 0.2 V clamp, so Rc is setting current, not gain.";
  } else {
    collector += npn ? "With the device off there is no drop, and the collector sits at the supply." : "With the device off the collector sits at ground.";
  }
  const avBypass = q.region === "active" ? -(q.ic / VT) * p.rc : 0;
  let emitter;
  if (p.re < 0.5) {
    emitter = ac.valid
      ? `Emitter is grounded. Gain from the base is ${fmtAv(ac.avBase)}, set by Rc/re′. Ie moves almost in proportion to β.`
      : "Emitter is grounded. There is no degeneration, and this region has no small-signal gain.";
  } else if (ac.valid) {
    emitter = `Re is ${fmtOhms(p.re)} against re′ of ${fmtOhms(ac.rePrime)}. Unbypassed base gain is ${fmtAv(ac.avBase)}. Bypassing Re at this same current would raise it to ${fmtAv(avBypass)}.`;
  } else {
    emitter = `Re holds the emitter at ${fmtV(q.ve)}. The small-signal gain formula does not apply in ${q.region}.`;
  }
  const pct = q.ic > 1e-6 ? sens * 100 : 0;
  const stability = q.ic > 1e-6
    ? `Halving β to ${Math.round(p.beta / 2)} moves Ic by ${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(0)}%, from ${fmtA(q.ic)} to ${fmtA(qHalf.ic)}. ${Math.abs(pct) < 15 ? "The emitter resistor, or a stiff divider, is doing the holding." : "Bias still tracks β. That is the limit of a single base resistor, unless Re is large compared with Rb/(β+1)."}`
    : "At β and at β/2 the device is essentially off.";
  let formula;
  if (ac.valid && p.bypass) {
    formula = `Av = −gm Rc = ${fmtAv(ac.avBase)} from the base. Re is bypassed, so it sets Ie and not the gain. re′ = ${fmtOhms(ac.rePrime)}.`;
  } else if (ac.valid) {
    formula = `Av = −β Rc / (rπ + (β+1) Re) = ${fmtAv(ac.avBase)} from the base, ${fmtAv(ac.avSource)} from the source. re′ = ${fmtOhms(ac.rePrime)}.`;
  } else {
    formula = "Small-signal gain is not defined in cutoff or saturation. The collector wave is the clamp, not a sine.";
  }
  const load = p.bypass
    ? "Dashed line is the AC load. The bypass cap removes Re at 1 kHz, so the slope is −1/Rc and the swing reaches a rail sooner. Open circle is the Q-point at half β."
    : "AC and DC load lines coincide: Re is in the signal path, and there is no external load. Open circle is the Q-point if β is halved.";
  const clip = clipped > 0.02 ? ` Clipping on ${Math.round(clipped * 100)}% of the cycle.` : "";
  const swing = a.vcMax - a.vcMin;
  const zoom = swing > 1e-6 && swing < p.vcc * 0.12 ? " Inset expands that swing." : "";
  const scope = `Source ${fmtV(p.vin)} peak through ${fmtOhms(p.rs)}. Collector ${fmtV(a.vcMin)} to ${fmtV(a.vcMax)}.${clip}${zoom}`;
  return { base, r1, r2, collector, emitter, formula, stability, load, scope, drop };
}

function liveText(a) {
  const { q, ac, p } = a;
  return `${p.polarity.toUpperCase()} ${p.bias} bias, ${q.region}. Ic ${fmtA(q.ic)}, gain ${ac.valid ? fmtAv(ac.avSource) : "0"}.`;
}

function readoutText(a) {
  const { p, q, ac } = a;
  const dev = p.polarity === "npn" ? "VCE" : "VEC";
  const lines = [
    ["Polarity", p.polarity.toUpperCase()],
    ["Bias", p.bias],
    ["VCC", `${p.vcc} V`],
    ["beta", String(Math.round(p.beta))],
    ...(p.bias === "fixed" ? [["Rb", fmtOhms(p.rb)]] : [["R1", fmtOhms(p.r1)], ["R2", fmtOhms(p.r2)]]),
    ["Rc", fmtOhms(p.rc)],
    ["Re", fmtOhms(p.re)],
    ["Rs", fmtOhms(p.rs)],
    ["Vin peak", fmtV(p.vin)],
    ["Bypass", p.bypass ? "on" : "off"],
    ["Region", q.region + (q.qual ? ` (${q.qual})` : "")],
    ["Ib", fmtA(q.ib)],
    ["Ic", fmtA(q.ic)],
    ["Ie", fmtA(q.ie)],
    ["VB", fmtV(q.vb)],
    ["VC", fmtV(q.vc)],
    ["VE", fmtV(q.ve)],
    ["VBE", fmtV(q.vbe)],
    [dev, fmtV(q.vce)],
    ["Av source", ac.valid ? fmtAv(ac.avSource) : "0"],
    ["Av base", ac.valid ? fmtAv(ac.avBase) : "0"],
    ["Zin", fmtOhms(ac.zin)],
    ["Pd", fmtEng(q.pd, "W")],
  ];
  const w = Math.max(...lines.map((r) => r[0].length));
  return lines.map((r) => r[0].padEnd(w + 2) + r[1]).join("\n");
}

async function copyReadout() {
  const text = readoutText(view);
  const box = $("copy-box");
  try {
    await navigator.clipboard.writeText(text);
    $("copy").textContent = "Copied";
    box.hidden = true;
    setTimeout(() => { $("copy").textContent = "Copy readout"; }, 1600);
  } catch {
    box.hidden = false;
    box.value = text;
    box.focus();
    box.select();
    $("copy").textContent = "Select the readout";
  }
}

function schematic(p) {
  const npn = p.polarity === "npn";
  const divider = p.bias === "divider";
  const parts = [];
  const W = 400;
  const H = 460;
  parts.push(`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${npn ? "NPN" : "PNP"} common-emitter schematic">`);
  parts.push(`<title>${npn ? "NPN" : "PNP"} common emitter, ${divider ? "divider" : "fixed"} bias</title>`);

  if (npn && !divider) parts.push(npnFixed(p));
  else if (!npn && !divider) parts.push(pnpFixed(p));
  else if (npn && divider) parts.push(npnDivider(p));
  else parts.push(pnpDivider(p));

  parts.push("</svg>");
  return parts.join("");
}

function npnFixed(p) {
  return [
    rail(118, 292, 36, "vcc"),
    resistorV(118, 36, 228, "rb", "Rb", "left"),
    resistorV(292, 36, 150, "rc", "Rc", "right"),
    seg(292, 150, 292, 182),
    node(292, 182),
    outTap(292, 182),
    transistor(292, 228, "npn", false),
    seg(256, 228, 118, 228),
    node(118, 228),
    inputBranch(118, 228),
    seg(292, 274, 292, 300),
    resistorV(292, 300, 400, "re", "Re", "left"),
    ground(292, 400),
    p.bypass ? bypassBeside(292, 300, 400) : "",
    text(250, 214, "vb", "n-vb", "end"),
    text(308, 292, "ve", "n-ve", "start"),
  ].join("");
}

function pnpFixed(p) {
  return [
    supplyStub(292, 36, "vcc"),
    resistorV(292, 36, 132, "re", "Re", "left"),
    seg(292, 132, 292, 150),
    transistor(292, 196, "pnp", true),
    seg(292, 242, 292, 268),
    node(292, 268),
    outTap(292, 268),
    resistorV(292, 268, 400, "rc", "Rc", "right"),
    ground(292, 400),
    seg(256, 196, 118, 196),
    node(118, 196),
    resistorV(118, 196, 400, "rb", "Rb", "left"),
    ground(118, 400),
    inputBranch(118, 196),
    p.bypass ? bypassBeside(292, 36, 132) : "",
    text(250, 182, "vb", "n-vb", "end"),
    text(308, 148, "ve", "n-ve", "start"),
  ].join("");
}

function npnDivider(p) {
  return [
    rail(108, 292, 36, "vcc"),
    resistorV(108, 36, 200, "r1", "R1", "left"),
    seg(108, 200, 108, 214),
    node(108, 214),
    resistorV(108, 214, 400, "r2", "R2", "left"),
    ground(108, 400),
    seg(108, 214, 256, 214),
    resistorV(292, 36, 146, "rc", "Rc", "right"),
    seg(292, 146, 292, 168),
    node(292, 168),
    outTap(292, 168),
    transistor(292, 214, "npn", false),
    inputBranch(108, 214),
    seg(292, 260, 292, 286),
    resistorV(292, 286, 400, "re", "Re", "left"),
    ground(292, 400),
    p.bypass ? bypassBeside(292, 286, 400) : "",
    text(150, 204, "vb", "n-vb", "start"),
    text(308, 280, "ve", "n-ve", "start"),
  ].join("");
}

function pnpDivider(p) {
  return [
    rail(118, 300, 36, "vcc"),
    resistorV(300, 36, 120, "re", "Re", "left"),
    seg(300, 120, 300, 140),
    transistor(300, 186, "pnp", true),
    seg(300, 232, 300, 258),
    node(300, 258),
    outTap(300, 258),
    resistorV(300, 258, 400, "rc", "Rc", "right"),
    ground(300, 400),
    resistorV(118, 36, 186, "r1", "R1", "left"),
    node(118, 186),
    seg(118, 186, 264, 186),
    resistorV(118, 186, 400, "r2", "R2", "left"),
    ground(118, 400),
    inputBranch(118, 186),
    p.bypass ? bypassBeside(300, 36, 120) : "",
    text(150, 176, "vb", "n-vb", "start"),
    text(316, 134, "ve", "n-ve", "start"),
  ].join("");
}

function supplyStub(x, y, id) {
  return `<line class="wire" x1="${x - 22}" y1="${y}" x2="${x}" y2="${y}" /><text id="${id}" x="${x - 28}" y="${y - 6}" font-size="15" text-anchor="end"></text>`;
}
function rail(x1, x2, y, id) {
  return `<line class="wire" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" /><text id="${id}" x="${(x1 + x2) / 2}" y="${y - 8}" font-size="15" text-anchor="middle"></text>`;
}
function outTap(x0, y) {
  const x1 = 384;
  return `${seg(x0, y, x1, y)}<circle class="node" cx="${x1}" cy="${y}" r="3.5" fill="none" stroke="currentColor" /><text id="n-vc" x="${x1 - 8}" y="${y - 8}" font-size="15" text-anchor="end"></text>`;
}
function seg(x1, y1, x2, y2) {
  return `<line class="wire" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
}
function node(x, y, open = false) {
  return open
    ? `<circle class="node" cx="${x}" cy="${y}" r="3.5" fill="none" stroke="currentColor" />`
    : `<circle class="node" cx="${x}" cy="${y}" r="3.2" />`;
}
function text(x, y, id, domId, anchor) {
  return `<text id="${domId}" x="${x}" y="${y}" font-size="15" text-anchor="${anchor}">${id}</text>`;
}
function ground(x, y) {
  return `<g class="ground"><line x1="${x - 14}" y1="${y}" x2="${x + 14}" y2="${y}" /><line x1="${x - 9}" y1="${y + 6}" x2="${x + 9}" y2="${y + 6}" /><line x1="${x - 4}" y1="${y + 12}" x2="${x + 4}" y2="${y + 12}" /></g>`;
}
function resistorV(x, y1, y2, part, name, side) {
  const span = y2 - y1;
  const body = Math.min(52, Math.max(36, span * 0.34));
  const y = y1 + (span - body) / 2;
  const tx = side === "left" ? x - 16 : x + 16;
  const anchor = side === "left" ? "end" : "start";
  return `<g class="part" data-part="${part}">
    <line class="wire" x1="${x}" y1="${y1}" x2="${x}" y2="${y}" />
    <line class="wire" x1="${x}" y1="${y + body}" x2="${x}" y2="${y2}" />
    <rect x="${x - 10}" y="${y}" width="20" height="${body}" rx="1" />
    <text x="${tx}" y="${y + body / 2 - 6}" font-size="15" text-anchor="${anchor}">${name}</text>
    <text id="val-${part}" x="${tx}" y="${y + body / 2 + 12}" font-size="15" text-anchor="${anchor}"></text>
  </g>`;
}
function inputBranch(x, y) {
  return `<g>
    <circle class="wire" cx="22" cy="${y}" r="14" />
    <path class="wire" d="M14 ${y} C 17 ${y - 8}, 20 ${y - 8}, 22 ${y} S 27 ${y + 8}, 30 ${y}" />
    <line class="wire" x1="36" y1="${y}" x2="44" y2="${y}" />
    <g class="part" data-part="rs">
      <rect x="44" y="${y - 8}" width="28" height="16" rx="1" />
      <text x="58" y="${y - 14}" font-size="15" text-anchor="middle">Rs</text>
      <text id="val-rs" x="58" y="${y + 28}" font-size="15" text-anchor="middle">Rs</text>
    </g>
    <line class="wire" x1="72" y1="${y}" x2="78" y2="${y}" />
    <g class="cap"><line x1="78" y1="${y - 10}" x2="78" y2="${y + 10}" /><line x1="84" y1="${y - 10}" x2="84" y2="${y + 10}" /></g>
    <line class="wire" x1="84" y1="${y}" x2="${x}" y2="${y}" />
  </g>`;
}
function bypassBeside(rx, y1, y2) {
  const span = y2 - y1;
  const body = Math.min(52, Math.max(36, span * 0.34));
  const lead = (span - body) / 2;
  const inset = Math.min(12, Math.max(6, lead * 0.45));
  return bypassCap(rx, y1 + inset, y2 - inset);
}
function bypassCap(rx, y1, y2) {
  const x = rx + 36;
  const mid = (y1 + y2) / 2;
  return `<g class="cap">
    <line class="wire" x1="${rx}" y1="${y1}" x2="${x}" y2="${y1}" />
    <line class="wire" x1="${rx}" y1="${y2}" x2="${x}" y2="${y2}" />
    <line class="wire" x1="${x}" y1="${y1}" x2="${x}" y2="${mid - 8}" />
    <line class="wire" x1="${x}" y1="${mid + 8}" x2="${x}" y2="${y2}" />
    <line x1="${x - 8}" y1="${mid - 5}" x2="${x + 8}" y2="${mid - 5}" />
    <line x1="${x - 8}" y1="${mid + 5}" x2="${x + 8}" y2="${mid + 5}" />
    <text x="${x + 12}" y="${mid + 4}" font-size="15">Cb</text>
  </g>`;
}
function transistor(cx, cy, polarity, emitterUp) {
  const up = emitterUp ? -1 : 1;
  const colY = cy - up * 46;
  const emY = cy + up * 46;
  const angle = emitterUp ? -128 : 52;
  const ax = cx + 8;
  const ay = cy + up * 20;
  return `<g>
    <circle class="wire" cx="${cx}" cy="${cy}" r="34" />
    <line class="wire" x1="${cx - 46}" y1="${cy}" x2="${cx - 8}" y2="${cy}" />
    <line class="wire" x1="${cx - 8}" y1="${cy - 16}" x2="${cx - 8}" y2="${cy + 16}" stroke-width="2.2" />
    <line class="wire" x1="${cx - 8}" y1="${cy - up * 10}" x2="${cx + 10}" y2="${cy - up * 28}" />
    <line class="wire" x1="${cx + 10}" y1="${cy - up * 28}" x2="${cx + 10}" y2="${colY}" />
    <line class="wire" x1="${cx + 10}" y1="${colY}" x2="${cx}" y2="${colY}" />
    <line class="wire" x1="${cx - 8}" y1="${cy + up * 10}" x2="${cx + 10}" y2="${cy + up * 28}" />
    <line class="wire" x1="${cx + 10}" y1="${cy + up * 28}" x2="${cx + 10}" y2="${emY}" />
    <line class="wire" x1="${cx + 10}" y1="${emY}" x2="${cx}" y2="${emY}" />
    ${arrow(ax, ay, angle, polarity === "pnp")}
    <text x="${cx + 40}" y="${cy + 4}" font-size="15">${polarity.toUpperCase()}</text>
  </g>`;
}
function arrow(x, y, deg, inward) {
  const a = (inward ? deg + 180 : deg) * Math.PI / 180;
  const s = 9;
  const x2 = x - s * Math.cos(a);
  const y2 = y - s * Math.sin(a);
  const px = Math.sin(a) * 4;
  const py = -Math.cos(a) * 4;
  return `<polygon points="${x},${y} ${x2 + px},${y2 + py} ${x2 - px},${y2 - py}" fill="currentColor" />`;
}

function updateSchematic(a) {
  const { p, q } = a;
  setSvg("vcc", `+${p.vcc} V`);
  setSvg("n-vc", fmtV(q.vc));
  setSvg("n-vb", fmtV(q.vb));
  setSvg("n-ve", fmtV(q.ve));
  setSvg("val-rc", fmtOhms(p.rc));
  setSvg("val-re", fmtOhms(p.re));
  setSvg("val-rb", fmtOhms(p.rb));
  setSvg("val-r1", fmtOhms(p.r1));
  setSvg("val-r2", fmtOhms(p.r2));
  setSvg("val-rs", fmtOhms(p.rs));
}
function setSvg(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function fit(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, h: rect.height };
}

function drawScope(a) {
  const canvas = $("scope");
  const { ctx, w, h } = fit(canvas);
  if (w < 20 || h < 20) return;
  ctx.clearRect(0, 0, w, h);
  const gap = 16;
  const topH = (h - gap) * 0.38;
  const botY = topH + gap;
  const botH = h - botY;
  drawGraticule(ctx, 0, 0, w, topH, a.p.vin || 0.01, true, a);
  drawGraticule(ctx, 0, botY, w, botH, a.p.vcc, false, a);
}

function drawGraticule(ctx, x, y, w, h, span, isInput, a) {
  const padL = 68;
  const padR = 12;
  const padT = 18;
  const padB = 8;
  ctx.fillStyle = "#181a18";
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = "#2c332c";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const yy = y + padT + ((h - padT - padB) * i) / 4;
    ctx.beginPath();
    ctx.moveTo(x + padL, yy);
    ctx.lineTo(x + w - padR, yy);
    ctx.stroke();
  }
  for (let i = 0; i <= 8; i++) {
    const xx = x + padL + ((w - padL - padR) * i) / 8;
    ctx.beginPath();
    ctx.moveTo(xx, y + padT);
    ctx.lineTo(xx, y + h - padB);
    ctx.stroke();
  }
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  ctx.font = "12px JetBrains Mono, ui-monospace, monospace";
  ctx.textBaseline = "top";
  if (isInput) {
    const amp = Math.max(span * 1.25, 0.002);
    ctx.fillStyle = "#9fd0de";
    ctx.fillText("source", x + 6, y + 2);
    ctx.fillStyle = "#9aa396";
    ctx.textAlign = "right";
    ctx.fillText(fmtV(amp), x + padL - 4, y + padT);
    ctx.fillText("0", x + padL - 4, y + padT + plotH / 2 - 6);
    ctx.textAlign = "left";
    const samples = a.samples;
    ctx.beginPath();
    ctx.strokeStyle = "#9fd0de";
    ctx.lineWidth = 1.6;
    samples.forEach((s, i) => {
      const px = x + padL + (plotW * i) / (samples.length - 1);
      const py = y + padT + plotH / 2 - (s.vin / amp) * (plotH / 2) * 0.92;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
  } else {
    const vcc = a.p.vcc;
    ctx.fillStyle = "#d5f06a";
    ctx.fillText("collector", x + 6, y + 2);
    ctx.fillStyle = "#9aa396";
    ctx.textAlign = "right";
    ctx.fillText(fmtV(vcc), x + padL - 4, y + padT);
    ctx.fillText("0", x + padL - 4, y + padT + plotH - 12);
    ctx.textAlign = "left";
    const yOf = (v) => y + padT + plotH - (v / vcc) * plotH;
    ctx.save();
    ctx.strokeStyle = "#3c463c";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x + padL, yOf(a.q.vc));
    ctx.lineTo(x + w - padR, yOf(a.q.vc));
    ctx.stroke();
    ctx.restore();
    const samples = a.samples;
    ctx.beginPath();
    ctx.strokeStyle = "#d5f06a";
    ctx.lineWidth = 1.7;
    samples.forEach((s, i) => {
      const px = x + padL + (plotW * i) / (samples.length - 1);
      const py = yOf(clamp(s.vc, 0, vcc));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    drawZoom(ctx, x, y, w, h, a);
  }
}

function drawZoom(ctx, x, y, w, h, a) {
  const swing = a.vcMax - a.vcMin;
  if (!(swing > 1e-6) || swing >= a.p.vcc * 0.12) return;
  const iw = Math.min(168, Math.max(96, w * 0.42));
  const ih = Math.min(76, Math.max(52, h * 0.34));
  const ix = x + w - 8 - iw;
  const qFrac = a.q.vc / Math.max(a.p.vcc, 0.1);
  const iy = qFrac < 0.45 ? y + 20 : y + h - 8 - ih;
  ctx.fillStyle = "#101210";
  ctx.fillRect(ix, iy, iw, ih);
  ctx.strokeStyle = "#6d7d52";
  ctx.lineWidth = 1;
  ctx.strokeRect(ix + 0.5, iy + 0.5, iw - 1, ih - 1);
  const mid = (a.vcMax + a.vcMin) / 2;
  const half = Math.max(swing * 0.72, 0.001);
  const top = iy + 16;
  const bot = iy + ih - 6;
  const yOf = (v) => (top + bot) / 2 - ((v - mid) / half) * ((bot - top) / 2);
  ctx.font = "12px JetBrains Mono, ui-monospace, monospace";
  ctx.fillStyle = "#d5f06a";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("expanded", ix + 6, iy + 3);
  ctx.beginPath();
  ctx.strokeStyle = "#d5f06a";
  ctx.lineWidth = 1.5;
  a.samples.forEach((s, i) => {
    const px = ix + 6 + ((iw - 12) * i) / (a.samples.length - 1);
    const py = yOf(s.vc);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
}

function drawLoad(phase) {
  if (!view) return;
  const canvas = $("loadline");
  const { ctx, w, h } = fit(canvas);
  if (w < 20 || h < 20) return;
  const a = view;
  const p = a.p;
  const q = a.q;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#f4efe6";
  ctx.fillRect(0, 0, w, h);
  const padL = 56;
  const padR = 18;
  const padT = 28;
  const padB = 46;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const vMax = p.vcc;
  const iMax = Math.max(q.intercept * 1.08, q.ic * 1.35, a.qHalf.ic * 1.2, 0.4e-3);
  const xOf = (v) => padL + (v / vMax) * plotW;
  const yOf = (i) => padT + plotH - (i / iMax) * plotH;

  ctx.fillStyle = "oklch(0.55 0.08 45 / 0.10)";
  ctx.fillRect(padL, padT, Math.max(0, xOf(0.2) - padL), plotH);

  ctx.strokeStyle = "oklch(0.32 0.02 75 / 0.18)";
  ctx.lineWidth = 1;
  ctx.font = "12px JetBrains Mono, ui-monospace, monospace";
  ctx.fillStyle = "#514c44";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let i = 0; i <= 4; i++) {
    const v = (vMax * i) / 4;
    const x = xOf(v);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    ctx.fillText(v >= 10 ? v.toFixed(0) : v.toFixed(1), x, padT + plotH + 6);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const ic = (iMax * i) / 4;
    const y = yOf(ic);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(sig(ic * 1e3, 2), padL - 6, y);
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("mA", padL, 6);
  ctx.textAlign = "center";
  ctx.fillText(p.polarity === "npn" ? "VCE" : "VEC", padL + plotW / 2, padT + plotH + 24);

  ctx.strokeStyle = "#1c1914";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(xOf(vMax), yOf(0));
  ctx.lineTo(xOf(0), yOf(Math.min(iMax, q.intercept)));
  ctx.stroke();

  if (p.bypass && q.region === "active") {
    const ic0 = q.ic + q.vce / p.rc;
    const vAt0 = q.vce + q.ic * p.rc;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "#8d4428";
    ctx.beginPath();
    ctx.moveTo(xOf(clamp(vAt0, 0, vMax)), yOf(0));
    ctx.lineTo(xOf(0), yOf(clamp(ic0, 0, iMax)));
    ctx.stroke();
    ctx.restore();
  }

  ctx.strokeStyle = "oklch(0.55 0.12 45 / 0.85)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  a.samples.forEach((s, i) => {
    const x = xOf(clamp(s.vce, 0, vMax));
    const y = yOf(clamp(s.ic, 0, iMax));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  const half = a.qHalf;
  dot(ctx, xOf(clamp(half.vce, 0, vMax)), yOf(clamp(half.ic, 0, iMax)), 5, "none", "#1c4a58");
  dot(ctx, xOf(clamp(q.vce, 0, vMax)), yOf(clamp(q.ic, 0, iMax)), 5.5, "#8d4428", "#f4efe6");

  const s = a.samples[Math.floor(phase * a.samples.length) % a.samples.length];
  const offQ = Math.abs(s.vce - q.vce) > 0.18 || Math.abs(s.ic - q.ic) > iMax * 0.025;
  if (offQ) dot(ctx, xOf(clamp(s.vce, 0, vMax)), yOf(clamp(s.ic, 0, iMax)), 4, "#1c1914", "#d5f06a");
}

function dot(ctx, x, y, r, fill, stroke) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  if (fill && fill !== "none") {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

function frame() {
  sweep = (sweep + 0.004) % 1;
  drawLoad(sweep);
  raf = requestAnimationFrame(frame);
}

function boot() {
  bindEvents();
  applyPreset("centered");
  render(true);
  if (!reduced) raf = requestAnimationFrame(frame);
  const ro = new ResizeObserver(() => {
    if (!view) return;
    drawScope(view);
    if (reduced) drawLoad(0.25);
  });
  ro.observe($("scope"));
  ro.observe($("loadline"));
  document.fonts.ready.then(() => { if (view) { drawScope(view); if (reduced) drawLoad(0.25); } });
}

boot();
