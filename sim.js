/**
 * Common-emitter bias and midband signal model.
 * Silicon, constant β, no Early effect, no junction capacitance.
 * Coupling and bypass capacitors are ideal at the displayed frequency.
 * The coupling capacitor holds the quiescent base voltage (no overdrive bias shift).
 */

export const VT = 0.02585;
export const IS = 1e-14;
export const VCE_SAT = 0.2;
export const TEMP_C = 25;

const IB_FLOOR = 1e-15;
const IC_CUTOFF = 1e-6;

export function clampParams(p) {
  const bias = p.bias === "divider" ? "divider" : "fixed";
  const polarity = p.polarity === "pnp" ? "pnp" : "npn";
  return {
    polarity,
    bias,
    vcc: clamp(num(p.vcc, 12), 1, 30),
    beta: clamp(num(p.beta, 100), 10, 500),
    rb: Math.max(num(p.rb, 1e6), 100),
    r1: Math.max(num(p.r1, 47e3), 100),
    r2: Math.max(num(p.r2, 10e3), 100),
    rc: Math.max(num(p.rc, 4700), 10),
    re: Math.max(num(p.re, 470), 0),
    rs: Math.max(num(p.rs, 1000), 10),
    vin: clamp(num(p.vin, 0.01), 0, 5),
    bypass: Boolean(p.bypass) && num(p.re, 470) > 0.5,
  };
}

export function thevenin(p) {
  if (p.bias === "fixed") {
    if (p.polarity === "npn") return { vth: p.vcc, rth: p.rb };
    return { vth: 0, rth: p.rb };
  }
  const rth = 1 / (1 / p.r1 + 1 / p.r2);
  const vth = p.vcc * p.r2 / (p.r1 + p.r2);
  return { vth, rth };
}

function vdrive(p, vth) {
  return p.polarity === "npn" ? vth : p.vcc - vth;
}

export function solveDC(raw) {
  const p = clampParams(raw);
  const { vth, rth } = thevenin(p);
  const drive = vdrive(p, vth);
  const fa = solveForward(drive, rth, p.re, p.beta);
  const faV = fa ? applyVoltages(p, fa, vth, rth) : null;
  const sat = solveSaturation(p, vth, rth, 0, null, null, false);
  const q = pickRegion(p, faV, sat, vth, rth);
  const intercept = p.vcc / (p.rc + p.re * (p.beta + 1) / p.beta);
  return {
    ...q,
    vth,
    rth,
    drive,
    vcc: p.vcc,
    beta: p.beta,
    polarity: p.polarity,
    bias: p.bias,
    intercept,
    pd: Math.max(0, q.vce) * Math.max(0, q.ic) + Math.max(0, q.vbe) * Math.max(0, q.ib),
  };
}

function solveForward(drive, rth, re, beta) {
  if (!(drive > 0.35)) return null;
  let ib = (drive - 0.65) / (rth + (beta + 1) * re + 1);
  if (!Number.isFinite(ib) || ib <= 0) ib = 1e-6;
  ib = Math.min(Math.max(ib, 1e-8), 0.2);
  for (let k = 0; k < 40; k++) {
    const ic = beta * ib;
    const vbe = VT * Math.log(ic / IS);
    const f = ib * rth + vbe + (beta + 1) * ib * re - drive;
    const df = rth + VT / ib + (beta + 1) * re;
    const step = f / df;
    let next = ib - step;
    if (next <= 0) next = ib * 0.5;
    if (next > 2) next = 2;
    if (Math.abs(next - ib) < 1e-16) {
      ib = next;
      break;
    }
    ib = next;
  }
  if (!(ib > IB_FLOOR) || !Number.isFinite(ib)) return null;
  const ic = beta * ib;
  const ie = (beta + 1) * ib;
  const vbe = VT * Math.log(ic / IS);
  return { ib, ic, ie, vbe };
}

function applyVoltages(p, fa, vth, rth) {
  if (p.polarity === "npn") {
    const ve = fa.ie * p.re;
    const vb = ve + fa.vbe;
    const vc = p.vcc - fa.ic * p.rc;
    return { ...fa, ve, vb, vc, vce: vc - ve, vth, rth };
  }
  const ve = p.vcc - fa.ie * p.re;
  const vb = ve - fa.vbe;
  const vc = fa.ic * p.rc;
  return { ...fa, ve, vb, vc, vce: ve - vc, vth, rth };
}

function solveSaturation(p, vth, rth, vin, vbq, veq, bypass) {
  const src = vbq == null ? 0 : vin + vbq;
  const useSrc = vbq != null;
  const rs = p.rs;
  const veFixed = bypass ? veq : null;
  if (p.polarity === "npn") return satNPN(p, vth, rth, src, useSrc, rs, veFixed);
  return satPNP(p, vth, rth, src, useSrc, rs, veFixed);
}

function baseCurrent(polarity, vth, rth, vb, src, useSrc, rs) {
  if (polarity === "npn") {
    return (vth - vb) / rth + (useSrc ? (src - vb) / rs : 0);
  }
  return (vb - vth) / rth + (useSrc ? (vb - src) / rs : 0);
}

function satNPN(p, vth, rth, src, useSrc, rs, veFixed) {
  const packAt = (ve) => {
    const vc = ve + VCE_SAT;
    const ic = (p.vcc - vc) / p.rc;
    if (ic <= 1e-8) return null;
    const vbe = VT * Math.log(ic / IS);
    const vb = ve + vbe;
    const ib = baseCurrent("npn", vth, rth, vb, src, useSrc, rs);
    return packSat(ib, ic, ve, vb, vc);
  };
  if (veFixed != null || p.re < 1e-3) return packAt(veFixed != null ? veFixed : 0);
  let lo = 0;
  let hi = Math.max(0, p.vcc - VCE_SAT - 1e-4);
  let best = null;
  for (let k = 0; k < 48; k++) {
    const ve = 0.5 * (lo + hi);
    const point = packAt(ve);
    if (!point) {
      hi = ve;
      continue;
    }
    const f = ve / p.re - point.ib - point.ic;
    best = point;
    if (f > 0) hi = ve;
    else lo = ve;
  }
  return best;
}

function satPNP(p, vth, rth, src, useSrc, rs, veFixed) {
  const packAt = (ve) => {
    const vc = ve - VCE_SAT;
    const ic = vc / p.rc;
    if (ic <= 1e-8) return null;
    const vbe = VT * Math.log(ic / IS);
    const vb = ve - vbe;
    const ib = baseCurrent("pnp", vth, rth, vb, src, useSrc, rs);
    return packSat(ib, ic, ve, vb, vc);
  };
  if (veFixed != null || p.re < 1e-3) return packAt(veFixed != null ? veFixed : p.vcc);
  let lo = VCE_SAT + 1e-3;
  let hi = p.vcc - 1e-4;
  let best = null;
  for (let k = 0; k < 48; k++) {
    const ve = 0.5 * (lo + hi);
    const point = packAt(ve);
    if (!point) {
      lo = ve;
      continue;
    }
    const f = (p.vcc - ve) / p.re - point.ib - point.ic;
    best = point;
    if (f > 0) lo = ve;
    else hi = ve;
  }
  return best;
}

function packSat(ib, ic, ve, vb, vc) {
  return {
    ib,
    ic,
    ie: ib + ic,
    ve,
    vb,
    vc,
    vbe: Math.abs(vb - ve),
    vce: Math.abs(vc - ve),
  };
}

function pickRegion(p, fa, sat, vth, rth) {
  const cutoff = cutoffState(p, vth, rth);
  if (!fa || fa.ic < IC_CUTOFF || fa.vbe < 0.5) return { ...cutoff, region: "cutoff" };
  if (fa.vce >= VCE_SAT - 1e-4) {
    const qual = qualify(p, fa);
    return { ...fa, region: "active", qual };
  }
  if (sat && sat.ib > 1e-9 && sat.ic > 0 && sat.ic / sat.ib < p.beta) {
    return { ...sat, region: "saturated", qual: "saturated" };
  }
  return { ...fa, region: "saturated", qual: "saturated", vce: Math.max(fa.vce, 0) };
}

function cutoffState(p, vth, rth) {
  if (p.polarity === "npn") {
    return {
      ib: 0, ic: 0, ie: 0, vbe: 0, vth, rth,
      ve: 0, vb: vth, vc: p.vcc, vce: p.vcc, qual: "cutoff",
    };
  }
  return {
    ib: 0, ic: 0, ie: 0, vbe: 0, vth, rth,
    ve: p.vcc, vb: vth, vc: 0, vce: p.vcc, qual: "cutoff",
  };
}

function qualify(p, fa) {
  const intercept = p.vcc / (p.rc + p.re * (p.beta + 1) / p.beta);
  if (fa.ic < 0.08 * intercept) return "starved";
  if (fa.vce < 0.8) return "near-sat";
  if (fa.ic > 0.75 * intercept) return "high";
  return "centered";
}

export function smallSignal(raw, q) {
  const p = clampParams(raw);
  if (!q || q.region !== "active" || q.ic < IC_CUTOFF) {
    return {
      valid: false,
      gm: 0, rpi: Infinity, rePrime: Infinity, zb: Infinity,
      zin: q ? q.rth : p.rb, avBase: 0, avSource: 0, atten: 0,
      headUp: 0, headDown: 0,
    };
  }
  const gm = q.ic / VT;
  const rpi = p.beta / gm;
  const rePrime = VT / Math.max(q.ie, 1e-15);
  const bypass = p.bypass;
  const zb = bypass ? rpi : rpi + (p.beta + 1) * p.re;
  const avBase = bypass ? -gm * p.rc : -(p.beta * p.rc) / (rpi + (p.beta + 1) * p.re);
  const zin = 1 / (1 / q.rth + 1 / zb);
  const atten = zin / (zin + p.rs);
  const avSource = atten * avBase;
  const heads = headroom(p, q);
  return { valid: true, gm, rpi, rePrime, zb, zin, avBase, avSource, atten, ...heads };
}

export function headroom(p, q) {
  if (q.region !== "active") return { headUp: 0, headDown: 0, icMax: q.ic };
  if (p.polarity === "npn") {
    const up = q.ic * p.rc;
    let icMax;
    if (p.bypass) icMax = (p.vcc - q.ve - VCE_SAT) / p.rc;
    else icMax = (p.vcc - VCE_SAT) / (p.rc + p.re * (p.beta + 1) / p.beta);
    const down = Math.max(0, icMax - q.ic) * p.rc;
    return { headUp: up, headDown: down, icMax };
  }
  const down = q.ic * p.rc;
  let icMax;
  if (p.bypass) icMax = (q.ve - VCE_SAT) / p.rc;
  else icMax = (p.vcc - VCE_SAT) / (p.rc + p.re * (p.beta + 1) / p.beta);
  const up = Math.max(0, icMax - q.ic) * p.rc;
  return { headUp: up, headDown: down, icMax };
}

function physicallyOnRails(p, s) {
  if (!s) return false;
  if (s.vc < -0.02 || s.vc > p.vcc + 0.02) return false;
  if (s.vce < VCE_SAT - 0.015) return false;
  if (s.ic < -1e-9) return false;
  return true;
}

export function solveSample(raw, q, vin) {
  const p = clampParams(raw);
  const { vth, rth } = thevenin(p);
  const fa = sampleForward({
    p, vth, rth, vin,
    vbq: q.vb,
    veq: q.ve,
    bypass: p.bypass,
    seed: Math.max(q.ib, 1e-8),
  });
  const conducting = fa && fa.vbe >= 0.45 && fa.ib > 1e-9 && fa.ic >= 0;
  if (conducting && fa.vce >= VCE_SAT - 1e-3 && physicallyOnRails(p, fa)) {
    return { ...fa, region: "active" };
  }
  const sat = solveSaturation(p, vth, rth, vin, q.vb, q.ve, p.bypass);
  const satOk = sat && sat.ib > 1e-9 && sat.ic > 1e-8 && sat.ic / sat.ib < p.beta && physicallyOnRails(p, sat);
  if (satOk && (!conducting || fa.vce < VCE_SAT)) return { ...sat, region: "saturated" };
  if (!conducting) return sampleCutoff(p, vth, rth, vin, q);
  return clampPoint(p, fa);
}

function clampPoint(p, fa) {
  let vc = Math.min(p.vcc, Math.max(0, fa.vc));
  const ve = fa.ve;
  let vce = p.polarity === "npn" ? vc - ve : ve - vc;
  if (vce < VCE_SAT) {
    vc = p.polarity === "npn" ? ve + VCE_SAT : ve - VCE_SAT;
    vc = Math.min(p.vcc, Math.max(0, vc));
    vce = Math.abs(vc - ve);
  }
  const ic = Math.max(0, p.polarity === "npn" ? (p.vcc - vc) / p.rc : vc / p.rc);
  return {
    ...fa,
    vc, ve, vce, ic,
    ie: Math.max(0, fa.ib) + ic,
    region: vce <= VCE_SAT + 0.02 ? "saturated" : "active",
  };
}

function sampleForward(ctx) {
  const { p, vth, rth, vin, vbq, veq, bypass } = ctx;
  let ib = ctx.seed;
  for (let k = 0; k < 28; k++) {
    const vbe = VT * Math.log(Math.max(p.beta * ib, 1e-30) / IS);
    const vb = p.polarity === "npn"
      ? (bypass ? veq + vbe : vbe + (p.beta + 1) * ib * p.re)
      : (bypass ? veq - vbe : p.vcc - (p.beta + 1) * ib * p.re - vbe);
    const f = p.polarity === "npn"
      ? (vth - vb) / rth + (vin + vbq - vb) / p.rs - ib
      : (vb - vth) / rth + (vb - vin - vbq) / p.rs - ib;
    const dvbMag = VT / ib + (bypass ? 0 : (p.beta + 1) * p.re);
    const dvb = p.polarity === "npn" ? dvbMag : -dvbMag;
    const df = p.polarity === "npn"
      ? -(1 / rth + 1 / p.rs) * dvbMag - 1
      : (1 / rth + 1 / p.rs) * dvb - 1;
    if (!Number.isFinite(df) || df === 0) break;
    const step = f / df;
    let next = ib - step;
    if (next <= 0) next = ib * 0.5;
    if (next > 1) next = 1;
    ib = next;
    if (Math.abs(step) < 1e-15) break;
  }
  if (!(ib > 0) || !Number.isFinite(ib)) return null;
  const ic = p.beta * ib;
  const ie = (p.beta + 1) * ib;
  const vbe = VT * Math.log(Math.max(ic, 1e-30) / IS);
  let ve, vb, vc;
  if (p.polarity === "npn") {
    ve = bypass ? veq : ie * p.re;
    vb = ve + vbe;
    vc = p.vcc - ic * p.rc;
  } else {
    ve = bypass ? veq : p.vcc - ie * p.re;
    vb = ve - vbe;
    vc = ic * p.rc;
  }
  const vce = p.polarity === "npn" ? vc - ve : ve - vc;
  return { ib, ic, ie, vbe, ve, vb, vc, vce };
}

function sampleCutoff(p, vth, rth, vin, q) {
  const src = vin + q.vb;
  let vb;
  if (p.polarity === "npn") {
    vb = (vth / rth + src / p.rs) / (1 / rth + 1 / p.rs);
  } else {
    vb = (vth / rth + src / p.rs) / (1 / rth + 1 / p.rs);
  }
  const ve = p.bypass ? q.ve : (p.polarity === "npn" ? 0 : p.vcc);
  const vc = p.polarity === "npn" ? p.vcc : 0;
  const vce = p.polarity === "npn" ? vc - ve : ve - vc;
  return { ib: 0, ic: 0, ie: 0, vbe: Math.abs(vb - ve), ve, vb, vc, vce, region: "cutoff" };
}

export function waveform(raw, q, n = 240) {
  const p = clampParams(raw);
  const samples = new Array(n);
  for (let i = 0; i < n; i++) {
    const phase = (i / n) * Math.PI * 4;
    const vin = p.vin * Math.sin(phase);
    const s = solveSample(p, q, vin);
    samples[i] = { t: i / n, phase, vin, ...s };
  }
  return samples;
}

export function analyze(raw) {
  const p = clampParams(raw);
  const q = solveDC(p);
  const qHalf = solveDC({ ...p, beta: Math.max(10, p.beta / 2) });
  const ac = smallSignal(p, q);
  const samples = waveform(p, q, 240);
  let clipped = 0;
  let vcMin = Infinity;
  let vcMax = -Infinity;
  for (const s of samples) {
    if (s.region !== "active") clipped++;
    if (s.vc < vcMin) vcMin = s.vc;
    if (s.vc > vcMax) vcMax = s.vc;
  }
  const sens = q.ic > IC_CUTOFF ? (qHalf.ic - q.ic) / q.ic : 0;
  return {
    p, q, qHalf, ac, samples,
    clipped: clipped / samples.length,
    vcMin, vcMax,
    sens,
    swing: vcMax - vcMin,
  };
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}
function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
