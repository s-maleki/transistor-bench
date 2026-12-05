/**
 * Common-emitter bias and midband signal model.
 * Silicon, constant β, no Early effect, no junction capacitance.
 * Coupling and bypass capacitors are ideal at the displayed frequency.
 * The coupling capacitor holds the quiescent base voltage (no overdrive bias shift).
 * Rf, when finite, ties collector to base in the bias and in the 1 kHz signal.
 * A non-finite Rf is an open circuit and removes that path.
 */

export const VT = 0.02585;
export const IS = 1e-14;
export const VCE_SAT = 0.2;
export const TEMP_C = 25;

const IB_FLOOR = 1e-15;
const IC_CUTOFF = 1e-6;
const RF_OPEN = 1e12;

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
    rf: normalizeRf(p.rf),
  };
}

function normalizeRf(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n >= RF_OPEN) return Infinity;
  return Math.max(n, 100);
}

function rfOpen(p) {
  return !Number.isFinite(p.rf);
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

function dcLine(p, vbe) {
  const gf = rfOpen(p) ? 0 : 1 / p.rf;
  const A = 1 + (p.re * (p.beta + 1)) / (p.beta * p.rc);
  const B = 1 / p.rc + gf;
  const C = p.vcc / p.rc + Math.max(0, vbe || 0) * gf;
  const intercept = gf === 0
    ? p.vcc / (p.rc + p.re * (p.beta + 1) / p.beta)
    : C / A;
  const vIntercept = gf === 0 ? p.vcc : C / B;
  return { A, B, C, intercept, vIntercept };
}

export function solveDC(raw) {
  const p = clampParams(raw);
  const { vth, rth } = thevenin(p);
  const drive = vdrive(p, vth);
  let faV = null;
  if (rfOpen(p)) {
    const fa = solveForward(drive, rth, p.re, p.beta);
    faV = fa ? applyVoltages(p, fa, vth, rth) : null;
  } else {
    faV = solveForwardFeedback(p, vth, rth);
  }
  const sat = solveSaturation(p, vth, rth, 0, null, null, false);
  const q = pickRegion(p, faV, sat, vth, rth);
  const line = dcLine(p, q.vbe || 0);
  return {
    ...q,
    vth,
    rth,
    drive,
    vcc: p.vcc,
    beta: p.beta,
    polarity: p.polarity,
    bias: p.bias,
    intercept: line.intercept,
    vIntercept: line.vIntercept,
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

function evalFeedback(p, vth, rth, ib, opt) {
  const gf = 1 / p.rf;
  const gc = 1 / p.rc;
  const gpar = gc + gf;
  const npn = p.polarity === "npn";
  const bypass = Boolean(opt.bypass);
  const gs = opt.gs || 0;
  const src = opt.src || 0;
  const ic = p.beta * ib;
  const ie = (p.beta + 1) * ib;
  const vbe = VT * Math.log(Math.max(ic, 1e-30) / IS);
  const ve = bypass ? opt.veq : (npn ? ie * p.re : p.vcc - ie * p.re);
  const vb = npn ? ve + vbe : ve - vbe;
  const vc = npn
    ? (p.vcc * gc + vb * gf - ic) / gpar
    : (ic + vb * gf) / gpar;
  const iBias = npn ? (vth - vb) / rth : (vb - vth) / rth;
  const iSource = gs ? (npn ? (src - vb) * gs : (vb - src) * gs) : 0;
  const iFb = npn ? (vc - vb) * gf : (vb - vc) * gf;
  const f = iBias + iSource + iFb - ib;
  const dvbMag = VT / Math.max(ib, 1e-30) + (bypass ? 0 : (p.beta + 1) * p.re);
  const dvb = npn ? dvbMag : -dvbMag;
  const dvc = npn ? (dvb * gf - p.beta) / gpar : (p.beta + dvb * gf) / gpar;
  const diBias = npn ? -dvb / rth : dvb / rth;
  const diSource = gs ? (npn ? -dvb * gs : dvb * gs) : 0;
  const diFb = npn ? (dvc - dvb) * gf : (dvb - dvc) * gf;
  const df = diBias + diSource + diFb - 1;
  const vce = npn ? vc - ve : ve - vc;
  return { ib, ic, ie, vbe, ve, vb, vc, vce, vth, rth, f, df };
}

function newtonFeedback(p, vth, rth, seed, opt) {
  let ib = seed;
  if (!(ib > 0) || !Number.isFinite(ib)) return null;
  let best = null;
  for (let k = 0; k < 36; k++) {
    const ev = evalFeedback(p, vth, rth, ib, opt);
    if (!Number.isFinite(ev.f) || !Number.isFinite(ev.vc) || !Number.isFinite(ev.vb)) break;
    const res = Math.abs(ev.f);
    if (!best || res < best.res) best = { ...ev, res };
    if (res < 1e-14) break;
    if (!Number.isFinite(ev.df) || ev.df === 0) break;
    let next = ib - ev.f / ev.df;
    if (next <= 0) next = ib * 0.5;
    if (next > 1.5) next = 1.5;
    if (Math.abs(next - ib) < 1e-16) break;
    ib = next;
  }
  if (!best || !(best.ic > 0) || !Number.isFinite(best.vce)) return null;
  if (best.res > 1e-8 + 1e-4 * best.ib) return null;
  return best;
}

function solveForwardFeedback(p, vth, rth) {
  const drive = vdrive(p, vth);
  const seeds = [];
  const open = solveForward(drive, rth, p.re, p.beta);
  if (open && open.ib > 0) seeds.push(open.ib);
  const guess = (Math.max(drive, 0) - 0.6) / (rth + (p.beta + 1) * p.re + p.rf / p.beta);
  if (Number.isFinite(guess) && guess > 0) seeds.push(Math.min(guess, 0.2));
  seeds.push(1e-5, 3e-5, 1e-4, 3e-4, 1e-3, 3e-3, 1e-2);
  let best = null;
  for (const seed of seeds) {
    const sol = newtonFeedback(p, vth, rth, seed, { bypass: false, gs: 0, src: 0, veq: 0 });
    if (!sol) continue;
    if (!best || sol.res < best.res) best = sol;
    if (sol.res < 1e-12) break;
  }
  if (!best) return null;
  return stripEval(best);
}

function stripEval(sol) {
  return {
    ib: sol.ib,
    ic: sol.ic,
    ie: sol.ie,
    vbe: sol.vbe,
    ve: sol.ve,
    vb: sol.vb,
    vc: sol.vc,
    vce: sol.vce,
    vth: sol.vth,
    rth: sol.rth,
  };
}

function solveIcImplicit(k, rf) {
  const c = VT / rf;
  let ic = Math.max(k, 0) + 0.7 / rf;
  if (!(ic > 1e-9)) ic = 1e-4;
  for (let n = 0; n < 25; n++) {
    const f = ic - c * Math.log(ic / IS) - k;
    const df = 1 - c / ic;
    if (!(df > 0.05)) {
      ic = Math.max(ic * 1.6, c / 0.05);
      continue;
    }
    let next = ic - f / df;
    if (next < c * 1.2) next = c * 1.2;
    if (next > 5) next = 5;
    if (Math.abs(next - ic) <= 1e-14 * Math.max(1, ic)) {
      ic = next;
      break;
    }
    ic = next;
  }
  const f = ic - c * Math.log(ic / IS) - k;
  if (!(ic > 1e-8) || Math.abs(f) > 1e-6 * Math.max(1, Math.abs(k))) return null;
  return ic;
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
    let ic;
    if (rfOpen(p)) ic = (p.vcc - vc) / p.rc;
    else {
      const k = (p.vcc - vc) / p.rc - VCE_SAT / p.rf;
      ic = solveIcImplicit(k, p.rf);
    }
    if (!(ic > 1e-8)) return null;
    const vbe = VT * Math.log(ic / IS);
    const vb = ve + vbe;
    let ib = baseCurrent("npn", vth, rth, vb, src, useSrc, rs);
    if (!rfOpen(p)) ib += (vc - vb) / p.rf;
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
    let ic;
    if (rfOpen(p)) ic = vc / p.rc;
    else {
      const k = vc / p.rc - VCE_SAT / p.rf;
      ic = solveIcImplicit(k, p.rf);
    }
    if (!(ic > 1e-8)) return null;
    const vbe = VT * Math.log(ic / IS);
    const vb = ve - vbe;
    let ib = baseCurrent("pnp", vth, rth, vb, src, useSrc, rs);
    if (!rfOpen(p)) ib += (vb - vc) / p.rf;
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

function solveOffNodes(p, vth, rth, src, gs) {
  const gf = 1 / p.rf;
  const gc = 1 / p.rc;
  const gb = 1 / rth;
  const gbb = gb + gs + gf;
  const rhsB = vth * gb + src * gs;
  const rhsC = p.polarity === "npn" ? p.vcc * gc : 0;
  const det = gbb * (gc + gf) - gf * gf;
  const vb = (rhsB * (gc + gf) + gf * rhsC) / det;
  const vc = (gbb * rhsC + gf * rhsB) / det;
  return { vb, vc };
}

function cutoffState(p, vth, rth) {
  if (!rfOpen(p)) {
    const nodes = solveOffNodes(p, vth, rth, 0, 0);
    const ve = p.polarity === "npn" ? 0 : p.vcc;
    const vb = nodes.vb;
    const vc = nodes.vc;
    const vce = p.polarity === "npn" ? vc - ve : ve - vc;
    return {
      ib: 0, ic: 0, ie: 0, vbe: 0, vth, rth,
      ve, vb, vc, vce, qual: "cutoff",
    };
  }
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
  const intercept = rfOpen(p)
    ? p.vcc / (p.rc + p.re * (p.beta + 1) / p.beta)
    : dcLine(p, fa.vbe).intercept;
  if (fa.ic < 0.08 * intercept) return "starved";
  if (fa.vce < 0.8) return "near-sat";
  if (fa.ic > 0.75 * intercept) return "high";
  return "centered";
}

function acSlope(p, q) {
  const gm = q.ic / VT;
  const rpi = p.beta / gm;
  const gpi = 1 / rpi;
  const gf = rfOpen(p) ? 0 : 1 / p.rf;
  const gc = 1 / p.rc;
  const grounded = p.bypass || p.re < 1e-3;
  let K;
  if (grounded) K = 1;
  else {
    const ge = 1 / p.re;
    K = ge / (gm + gpi + ge);
  }
  const avBase = (gf - gm * K) / (gc + gf);
  const dvcDic = avBase / (gm * K);
  const dveDic = grounded ? 0 : p.re * (p.beta + 1) / p.beta;
  const dvceDic = dvcDic - dveDic;
  const dicDvce = Math.abs(dvceDic) > 1e-18 ? 1 / dvceDic : 0;
  const yb = K * gpi + (1 - avBase) * gf;
  const zb = yb > 1e-18 ? 1 / yb : Infinity;
  return { gm, rpi, K, avBase, zb, dicDvce };
}

export function smallSignal(raw, q) {
  const p = clampParams(raw);
  if (!q || q.region !== "active" || q.ic < IC_CUTOFF) {
    return {
      valid: false,
      gm: 0, rpi: Infinity, rePrime: Infinity, zb: Infinity,
      zin: q ? q.rth : p.rb, avBase: 0, avSource: 0, atten: 0,
      headUp: 0, headDown: 0, dicDvce: 0,
    };
  }
  const core = rfOpen(p) ? signalOpen(p, q) : signalFeedback(p, q);
  const heads = headroom(p, q);
  return { valid: true, ...core, ...heads };
}

function signalOpen(p, q) {
  const gm = q.ic / VT;
  const rpi = p.beta / gm;
  const rePrime = VT / Math.max(q.ie, 1e-15);
  const bypass = p.bypass;
  const zb = bypass ? rpi : rpi + (p.beta + 1) * p.re;
  const avBase = bypass ? -gm * p.rc : -(p.beta * p.rc) / (rpi + (p.beta + 1) * p.re);
  const zin = 1 / (1 / q.rth + 1 / zb);
  const atten = zin / (zin + p.rs);
  const avSource = atten * avBase;
  const dicDvce = bypass
    ? -1 / p.rc
    : -1 / (p.rc + p.re * (p.beta + 1) / p.beta);
  return { gm, rpi, rePrime, zb, zin, avBase, avSource, atten, dicDvce };
}

function signalFeedback(p, q) {
  const s = acSlope(p, q);
  const rePrime = VT / Math.max(q.ie, 1e-15);
  const zin = 1 / (1 / q.rth + (Number.isFinite(s.zb) ? 1 / s.zb : 0));
  const atten = zin / (zin + p.rs);
  const avSource = atten * s.avBase;
  return {
    gm: s.gm,
    rpi: s.rpi,
    rePrime,
    zb: s.zb,
    zin,
    avBase: s.avBase,
    avSource,
    atten,
    dicDvce: s.dicDvce,
  };
}

export function headroom(p, q) {
  if (!rfOpen(p)) return headroomFeedback(p, q);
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

function headroomFeedback(p, q) {
  if (q.region !== "active") return { headUp: 0, headDown: 0, icMax: q.ic };
  if (p.bypass) return headroomBypassFeedback(p, q);
  const line = dcLine(p, q.vbe);
  const icSat = Math.max(0, (line.C - line.B * VCE_SAT) / line.A);
  const vceCut = line.vIntercept;
  const vcCut = p.polarity === "npn" ? vceCut : p.vcc - vceCut;
  const ieFactor = p.re * (p.beta + 1) / p.beta;
  const veSat = p.polarity === "npn" ? icSat * ieFactor : p.vcc - icSat * ieFactor;
  const vcSat = p.polarity === "npn" ? veSat + VCE_SAT : veSat - VCE_SAT;
  if (p.polarity === "npn") {
    return {
      headUp: Math.max(0, vcCut - q.vc),
      headDown: Math.max(0, q.vc - vcSat),
      icMax: icSat,
    };
  }
  return {
    headUp: Math.max(0, vcSat - q.vc),
    headDown: Math.max(0, q.vc - vcCut),
    icMax: icSat,
  };
}

function headroomBypassFeedback(p, q) {
  const m = acSlope(p, q).dicDvce;
  if (!(m < 0)) return { headUp: 0, headDown: 0, icMax: q.ic };
  const vceCut = q.vce + (0 - q.ic) / m;
  if (p.polarity === "npn") {
    const vcSat = Math.min(p.vcc, Math.max(0, q.ve + VCE_SAT));
    const vcCut = Math.min(p.vcc, Math.max(0, q.ve + vceCut));
    return {
      headUp: Math.max(0, vcCut - q.vc),
      headDown: Math.max(0, q.vc - vcSat),
      icMax: Math.max(0, q.ic + m * (VCE_SAT - q.vce)),
    };
  }
  const vcSat = Math.min(p.vcc, Math.max(0, q.ve - VCE_SAT));
  const vcCut = Math.min(p.vcc, Math.max(0, q.ve - vceCut));
  return {
    headUp: Math.max(0, vcSat - q.vc),
    headDown: Math.max(0, q.vc - vcCut),
    icMax: Math.max(0, q.ic + m * (VCE_SAT - q.vce)),
  };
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
  if (!rfOpen(p)) {
    let vc = Math.min(p.vcc, Math.max(0, fa.vc));
    const ve = fa.ve;
    let vce = p.polarity === "npn" ? vc - ve : ve - vc;
    if (vce < VCE_SAT) {
      vc = p.polarity === "npn" ? ve + VCE_SAT : ve - VCE_SAT;
      vc = Math.min(p.vcc, Math.max(0, vc));
      vce = Math.abs(vc - ve);
    }
    const gf = 1 / p.rf;
    const icRaw = p.polarity === "npn"
      ? (p.vcc - vc) / p.rc - (vc - fa.vb) * gf
      : vc / p.rc - (fa.vb - vc) * gf;
    const ic = Math.max(0, icRaw);
    return {
      ...fa,
      vc, ve, vce, ic,
      ie: Math.max(0, fa.ib) + ic,
      region: vce <= VCE_SAT + 0.02 ? "saturated" : "active",
    };
  }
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
  if (!rfOpen(ctx.p)) return sampleForwardFeedback(ctx);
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

function sampleForwardFeedback(ctx) {
  const { p, vth, rth, vin, vbq, veq, bypass } = ctx;
  const seeds = [ctx.seed, ctx.seed * 0.5, ctx.seed * 2, 1e-5, 1e-4, 1e-3];
  let best = null;
  for (const seed of seeds) {
    const sol = newtonFeedback(p, vth, rth, seed, {
      bypass,
      veq,
      src: vin + vbq,
      gs: 1 / p.rs,
    });
    if (!sol) continue;
    if (!best || sol.res < best.res) best = sol;
    if (sol.res < 1e-12) break;
  }
  if (!best) return null;
  return stripEval(best);
}

function sampleCutoff(p, vth, rth, vin, q) {
  if (!rfOpen(p)) return sampleCutoffFeedback(p, vth, rth, vin, q);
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

function sampleCutoffFeedback(p, vth, rth, vin, q) {
  const src = vin + q.vb;
  const nodes = solveOffNodes(p, vth, rth, src, 1 / p.rs);
  const ve = p.bypass ? q.ve : (p.polarity === "npn" ? 0 : p.vcc);
  const vb = nodes.vb;
  const vc = Math.min(p.vcc, Math.max(0, nodes.vc));
  const vce = Math.abs(vc - ve);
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

function waveStats(samples) {
  let clipped = 0;
  let vcMin = Infinity;
  let vcMax = -Infinity;
  for (const s of samples) {
    if (s.region !== "active") clipped++;
    if (s.vc < vcMin) vcMin = s.vc;
    if (s.vc > vcMax) vcMax = s.vc;
  }
  return {
    clipped: clipped / samples.length,
    vcMin,
    vcMax,
    swing: vcMax - vcMin,
  };
}

export function analyze(raw) {
  const p = clampParams(raw);
  const q = solveDC(p);
  const qHalf = solveDC({ ...p, beta: Math.max(10, p.beta / 2) });
  const ac = smallSignal(p, q);
  const samples = waveform(p, q, 240);
  const stats = waveStats(samples);
  let open = null;
  if (!rfOpen(p)) {
    const pOpen = { ...p, rf: Infinity };
    const qOpen = solveDC(pOpen);
    const acOpen = smallSignal(pOpen, qOpen);
    const samplesOpen = waveform(pOpen, qOpen, 240);
    open = { q: qOpen, ac: acOpen, samples: samplesOpen, ...waveStats(samplesOpen) };
  }
  const sens = q.ic > IC_CUTOFF ? (qHalf.ic - q.ic) / q.ic : 0;
  return {
    p, q, qHalf, ac, samples, open,
    clipped: stats.clipped,
    vcMin: stats.vcMin,
    vcMax: stats.vcMax,
    sens,
    swing: stats.swing,
  };
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}
function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
