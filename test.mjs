import { VT, analyze, solveDC, solveSample, smallSignal } from "./sim.js";

let failed = 0;
function check(name, cond, extra) {
  if (!cond) {
    failed++;
    console.error("FAIL", name, extra ?? "");
  } else {
    console.log("ok  ", name);
  }
}
function near(a, b, tol, name) {
  const ok = Math.abs(a - b) <= tol;
  check(name, ok, `got ${a} expected ${b} ± ${tol}`);
}

const base = {
  polarity: "npn", bias: "fixed", vcc: 12, beta: 100,
  rb: 1e6, rc: 4700, re: 470, rs: 1000, vin: 0.01, bypass: false,
};

const q = solveDC(base);
console.log("Q", {
  ib_uA: q.ib * 1e6, ic_mA: q.ic * 1e3, ie_mA: q.ie * 1e3,
  vb: q.vb, vc: q.vc, ve: q.ve, vbe: q.vbe, vce: q.vce, region: q.region, qual: q.qual,
});
check("npn fixed active", q.region === "active");
near(q.ic, 1.08e-3, 0.08e-3, "ic ~ 1.08 mA");
near(q.vce, 6.4, 0.4, "vce ~ 6.4 V");
near(q.vbe, 0.66, 0.03, "vbe ~ 0.66");
// KCL
near((q.vth - q.vb) / q.rth, q.ib, q.ib * 0.01 + 1e-9, "npn kcl");
// KVL
near(q.vc, base.vcc - q.ic * base.rc, 1e-6, "collector drop");
near(q.vce, q.vc - q.ve, 1e-9, "vce definition");

const ac = smallSignal(base, q);
console.log("Av", ac.avBase, ac.avSource, "Zin", ac.zin, "re", ac.rePrime);
near(ac.avBase, -9.5, 0.6, "unbypassed Av ~ -9.5");
check("inverting", ac.avSource < 0);

const re0 = solveDC({ ...base, re: 0 });
const ac0 = smallSignal({ ...base, re: 0 }, re0);
console.log("Re0", { ic: re0.ic, vce: re0.vce, av: ac0.avBase, region: re0.region });
check("re0 still active", re0.region === "active");
check("re0 higher gain", Math.abs(ac0.avBase) > Math.abs(ac.avBase) * 5);

const sat = solveDC({ ...base, rb: 10e3, rc: 4700, re: 100 });
console.log("SAT", { ic: sat.ic, ib: sat.ib, vce: sat.vce, region: sat.region, forced: sat.ic / sat.ib });
check("saturated", sat.region === "saturated");
near(sat.vce, 0.2, 0.02, "vce sat");
check("forced beta < beta", sat.ic / sat.ib < 100);

const starved = solveDC({ ...base, rb: 50e6 });
console.log("STARVED", { ic_uA: starved.ic * 1e6, region: starved.region, qual: starved.qual, vbe: starved.vbe });
check("starved still labeled", starved.region === "active" || starved.region === "cutoff");

const cutDiv = solveDC({
  polarity: "npn", bias: "divider", vcc: 12, beta: 100,
  r1: 100e3, r2: 1e3, rc: 4700, re: 1000,
});
console.log("CUTDIV", { vth: cutDiv.vth, ic: cutDiv.ic, region: cutDiv.region, vb: cutDiv.vb });
check("divider cutoff", cutDiv.region === "cutoff");

const div = solveDC({
  polarity: "npn", bias: "divider", vcc: 12, beta: 100,
  r1: 47e3, r2: 10e3, rc: 4700, re: 1000,
});
const divHalf = solveDC({
  polarity: "npn", bias: "divider", vcc: 12, beta: 50,
  r1: 47e3, r2: 10e3, rc: 4700, re: 1000,
});
console.log("DIV", { ic: div.ic, vce: div.vce, region: div.region, vb: div.vb, ve: div.ve, vth: div.vth });
check("divider active", div.region === "active");
const sensDiv = Math.abs(divHalf.ic - div.ic) / div.ic;
const fixedHalf = solveDC({ ...base, beta: 50 });
const sensFix = Math.abs(fixedHalf.ic - q.ic) / q.ic;
console.log("sens divider", sensDiv, "fixed", sensFix);
check("divider more stable than fixed", sensDiv < sensFix * 0.5);

const pnp = solveDC({ ...base, polarity: "pnp" });
console.log("PNP", { ic: pnp.ic, vce: pnp.vce, vc: pnp.vc, ve: pnp.ve, vb: pnp.vb, region: pnp.region });
near(pnp.ic, q.ic, 1e-6, "pnp current matches npn");
near(pnp.vce, q.vce, 1e-3, "pnp vec matches npn vce");
near((pnp.vb - pnp.vth) / pnp.rth, pnp.ib, pnp.ib * 0.01 + 1e-9, "pnp kcl");
check("pnp ve near rail", pnp.ve > pnp.vc);

// vin=0 sample matches DC
for (const polarity of ["npn", "pnp"]) {
  for (const bypass of [false, true]) {
    for (const extra of [{}, { re: 0 }, { rb: 10e3, re: 100, rc: 4700 }]) {
      const params = { ...base, polarity, bypass, ...extra };
      const qq = solveDC(params);
      const s = solveSample(params, qq, 0);
      const tag = `${polarity} bypass=${bypass} re=${params.re} rb=${params.rb} ${qq.region}`;
      near(s.vc, qq.vc, 0.02, `vin0 vc ${tag}`);
      near(s.ic, qq.ic, Math.max(2e-5, qq.ic * 0.02), `vin0 ic ${tag}`);
      near(s.vb, qq.vb, 0.03, `vin0 vb ${tag}`);
    }
  }
}

// finite difference gain matches small signal
{
  const qq = solveDC(base);
  const acb = smallSignal(base, qq);
  const sp = solveSample(base, qq, 1e-4);
  const sm = solveSample(base, qq, -1e-4);
  const av = (sp.vc - sm.vc) / 2e-4;
  console.log("FD av", av, "ss", acb.avSource);
  near(av, acb.avSource, Math.abs(acb.avSource) * 0.08 + 0.05, "fd matches ss npn");
}
{
  const params = { ...base, polarity: "pnp" };
  const qq = solveDC(params);
  const acb = smallSignal(params, qq);
  const sp = solveSample(params, qq, 1e-4);
  const sm = solveSample(params, qq, -1e-4);
  const av = (sp.vc - sm.vc) / 2e-4;
  console.log("FD pnp av", av, "ss", acb.avSource, "regions", sp.region, sm.region);
  near(av, acb.avSource, Math.abs(acb.avSource) * 0.08 + 0.05, "fd matches ss pnp");
  check("pnp inverting", av < 0);
}

// bypass raises gain, does not move DC
{
  const on = solveDC({ ...base, bypass: true });
  const off = solveDC({ ...base, bypass: false });
  near(on.ic, off.ic, 1e-9, "bypass does not move DC");
  const aOn = smallSignal({ ...base, bypass: true }, on);
  const aOff = smallSignal({ ...base, bypass: false }, off);
  check("bypass gain larger", Math.abs(aOn.avBase) > Math.abs(aOff.avBase) * 5);
  console.log("bypass Av", aOn.avBase, "off", aOff.avBase);
}

// clipping appears when bypassed and driven
{
  const a = analyze({ ...base, bypass: true, vin: 0.05 });
  console.log("clip fraction", a.clipped, "swing", a.swing, "region", a.q.region);
  check("large bypassed drive clips", a.clipped > 0.05);
  check("some samples still exist", a.samples.length === 240);
  check("no NaN in waveform", a.samples.every((s) => Number.isFinite(s.vc) && Number.isFinite(s.ic)));
}

// divider both polarities, mirrored resistors
{
  const n = solveDC({ polarity: "npn", bias: "divider", vcc: 12, beta: 100, r1: 47e3, r2: 10e3, rc: 4700, re: 1000 });
  const m = solveDC({ polarity: "pnp", bias: "divider", vcc: 12, beta: 100, r1: 10e3, r2: 47e3, rc: 4700, re: 1000 });
  console.log("mirror", n.region, n.ic, n.vce, m.region, m.ic, m.vce);
  check("mirrored divider both active", n.region === "active" && m.region === "active");
  near(n.ic, m.ic, n.ic * 0.05, "mirrored divider currents");
}

// same divider without swap saturates or runs hot on PNP
{
  const m = solveDC({ polarity: "pnp", bias: "divider", vcc: 12, beta: 100, r1: 47e3, r2: 10e3, rc: 4700, re: 1000 });
  console.log("unmirrored pnp", m.region, m.ic, m.vce, m.qual);
  check("unmirrored pnp not a healthy centered stage", m.region !== "active" || m.qual !== "centered");
}

// rails: collector never leaves the supply, device voltage never goes negative
for (const polarity of ["npn", "pnp"]) {
  for (const bypass of [false, true]) {
    for (const vin of [0.05, 0.2, 1]) {
      const a = analyze({ ...base, polarity, bypass, vin });
      const bad = a.samples.filter((s) => s.vc < -0.03 || s.vc > 12.03 || s.vce < -0.03 || !Number.isFinite(s.vc));
      check(`rails ${polarity} bypass=${bypass} vin=${vin}`, bad.length === 0, bad[0]);
    }
  }
}
{
  const a = analyze({ ...base, bypass: true, vin: 0.05 });
  const sat = a.samples.filter((s) => s.region === "saturated");
  check("bypassed 50 mV does clip", sat.length > 10);
  check("clipped collector stays above sat floor", sat.every((s) => s.vce >= 0.18));
  console.log("bypass 50mV clip", a.clipped, "vc", a.vcMin, a.vcMax);
}

function kclResiduals(params, qq) {
  const gf = Number.isFinite(params.rf) ? 1 / params.rf : 0;
  const npn = params.polarity !== "pnp";
  const iBias = npn ? (qq.vth - qq.vb) / qq.rth : (qq.vb - qq.vth) / qq.rth;
  const iFb = npn ? (qq.vc - qq.vb) * gf : (qq.vb - qq.vc) * gf;
  const iRc = npn ? (params.vcc - qq.vc) / params.rc : qq.vc / params.rc;
  const iRfCol = npn ? (qq.vc - qq.vb) * gf : (qq.vb - qq.vc) * gf;
  return {
    base: iBias + iFb - qq.ib,
    collector: iRc - iRfCol - qq.ic,
  };
}

function solveNodal(p, q) {
  const gm = q.ic / VT;
  const rpi = p.beta / gm;
  const Gth = 1 / q.rth;
  const Gs = 1 / p.rs;
  const Gf = Number.isFinite(p.rf) ? 1 / p.rf : 0;
  const Gc = 1 / p.rc;
  const Gpi = 1 / rpi;
  const grounded = p.bypass || p.re < 1e-3;
  const vs = 1;
  if (grounded) {
    const a = Gth + Gs + Gf + Gpi;
    const b = -Gf;
    const c = gm - Gf;
    const d = Gc + Gf;
    const e = Gs * vs;
    const det = a * d - b * c;
    const vb = e * d / det;
    const vc = -e * c / det;
    return vc / vs;
  }
  const Ge = 1 / p.re;
  const A = [
    [Gth + Gs + Gf + Gpi, -Gf, -Gpi],
    [gm - Gf, Gc + Gf, -gm],
    [-(Gpi + gm), 0, Ge + Gpi + gm],
  ];
  const rhs = [Gs * vs, 0, 0];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [rhs[col], rhs[piv]] = [rhs[piv], rhs[col]];
    const div = A[col][col];
    for (let r = col + 1; r < 3; r++) {
      const f = A[r][col] / div;
      for (let c = col; c < 3; c++) A[r][c] -= f * A[col][c];
      rhs[r] -= f * rhs[col];
    }
  }
  const x = [0, 0, 0];
  for (let i = 2; i >= 0; i--) {
    let s = rhs[i];
    for (let c = i + 1; c < 3; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x[1] / vs;
}

// Rf omitted matches an explicit open circuit, and a huge Rf is the same path.
{
  const omitted = solveDC(base);
  const opened = solveDC({ ...base, rf: Infinity });
  const huge = solveDC({ ...base, rf: 1e15 });
  near(opened.ic, omitted.ic, 1e-12, "open rf ic matches omitted");
  near(opened.vc, omitted.vc, 1e-12, "open rf vc matches omitted");
  near(huge.ic, omitted.ic, 1e-12, "huge rf treated as open");
  const acO = smallSignal({ ...base, rf: Infinity }, opened);
  const acM = smallSignal(base, omitted);
  near(acO.avSource, acM.avSource, 1e-9, "open rf gain matches omitted");
}

const feedbackCases = [];
for (const polarity of ["npn", "pnp"]) {
  for (const bias of ["fixed", "divider"]) {
    for (const bypass of [false, true]) {
      const divider = bias === "divider"
        ? (polarity === "npn"
          ? { r1: 47e3, r2: 10e3, re: 1000 }
          : { r1: 10e3, r2: 47e3, re: 1000 })
        : { rb: 1e6, re: 470 };
      feedbackCases.push({
        ...base,
        polarity,
        bias,
        bypass,
        ...divider,
        rc: 4700,
        rs: 1000,
        vin: 0.01,
      });
    }
  }
}

for (const params of feedbackCases) {
  const tag = `${params.polarity} ${params.bias} bypass=${params.bypass}`;
  const openQ = solveDC(params);
  const openAc = smallSignal(params, openQ);
  let prevMag = Math.abs(openAc.avSource);
  const values = [1e6, 220e3, 100e3, 47e3, 22e3, 10e3, 4.7e3];
  for (const rf of values) {
    const withRf = { ...params, rf };
    const qq = solveDC(withRf);
    const res = kclResiduals(withRf, qq);
    near(res.base, 0, 2e-8 + Math.abs(qq.ib) * 1e-4, `base kcl ${tag} rf=${rf}`);
    near(res.collector, 0, 2e-8 + Math.abs(qq.ic) * 1e-4, `collector kcl ${tag} rf=${rf}`);
    if (qq.region === "active") {
      near(qq.vbe, VT * Math.log(qq.ic / 1e-14), 1e-6, `vbe law ${tag} rf=${rf}`);
      const onLine = qq.intercept * (1 - qq.vce / qq.vIntercept);
      near(qq.ic, onLine, Math.max(2e-6, Math.abs(qq.ic) * 0.01), `q on dc line ${tag} rf=${rf}`);
      const acb = smallSignal(withRf, qq);
      check(`inverting ${tag} rf=${rf}`, acb.avSource < 0, acb.avSource);
      const nodal = solveNodal(withRf, qq);
      near(acb.avSource, nodal, Math.abs(nodal) * 0.002 + 1e-4, `nodal ${tag} rf=${rf}`);
      const sp = solveSample(withRf, qq, 1e-4);
      const sm = solveSample(withRf, qq, -1e-4);
      const fd = (sp.vc - sm.vc) / 2e-4;
      near(fd, acb.avSource, Math.abs(acb.avSource) * 0.1 + 0.05, `fd ${tag} rf=${rf}`);
      const z = solveSample(withRf, qq, 0);
      near(z.vc, qq.vc, 0.02, `vin0 vc ${tag} rf=${rf}`);
      near(z.ic, qq.ic, Math.max(2e-5, qq.ic * 0.02), `vin0 ic ${tag} rf=${rf}`);
      if (openAc.valid && acb.valid) {
        // A bypassed stage at a very large Rf can gain a little: Ic rises, gm rises,
        // and the loop gain is still small. Tighter feedback then brings the gain down.
        const weakBypass = params.bypass && rf >= 1e6;
        if (!weakBypass) {
          check(`gain falls as Rf shrinks ${tag} rf=${rf}`, Math.abs(acb.avSource) <= prevMag * 1.02 + 0.05, `${acb.avSource} vs ${prevMag}`);
        }
        prevMag = Math.abs(acb.avSource);
      }
      check(`headroom finite ${tag} rf=${rf}`, Number.isFinite(acb.headUp) && Number.isFinite(acb.headDown));
    }
  }
  const mild = analyze({ ...params, rf: 100e3 });
  check(`compare present ${tag}`, mild.open && mild.open.ac);
  check(`rails finite ${tag}`, mild.samples.every((s) => s.vc >= -0.03 && s.vc <= params.vcc + 0.03 && s.vce >= -0.03 && Number.isFinite(s.vc)));
  check(`open rails ${tag}`, mild.open.samples.every((s) => Number.isFinite(s.vc)));
}

// Centered fixed NPN: smaller Rf lowers closed-loop gain while the stage stays active.
{
  const sweep = [Infinity, 470e3, 220e3, 100e3, 47e3, 22e3, 10e3];
  let prev = Infinity;
  console.log("rf sweep fixed npn");
  for (const rf of sweep) {
    const a = analyze({ ...base, rf, vin: 0.01 });
    const av = a.ac.valid ? a.ac.avSource : 0;
    console.log(" ", rf, a.q.region, a.q.qual, "ic", a.q.ic, "vc", a.q.vc, "vce", a.q.vce, "av", av, "swing", a.swing, "openSwing", a.open && a.open.swing);
    if (a.q.region === "active" && a.ac.valid && Number.isFinite(prev)) {
      check(`monotone gain rf=${rf}`, Math.abs(av) <= prev + 0.02, `${av} prev ${prev}`);
    }
    if (a.ac.valid) prev = Math.abs(av);
  }
  const demo = analyze({ ...base, rf: 47e3, vin: 0.01 });
  const openOnly = analyze(base);
  check("47k still active", demo.q.region === "active");
  check("47k less gain than open", Math.abs(demo.ac.avSource) < Math.abs(openOnly.ac.avSource) * 0.85);
  check("47k smaller swing than open", demo.swing < openOnly.swing * 0.9);
  near(demo.open.ac.avSource, openOnly.ac.avSource, 1e-9, "stored open gain matches a fresh open analyze");
  near(demo.open.q.ic, openOnly.q.ic, 1e-12, "stored open q matches");
}

// Divider and PNP also drop gain between open and 10 kΩ when still active.
{
  const jobs = [
    { polarity: "npn", bias: "divider", r1: 47e3, r2: 10e3, re: 1000, rc: 4700 },
    { polarity: "pnp", bias: "fixed", rb: 1e6, re: 470, rc: 4700 },
    { polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000, rc: 4700 },
  ];
  for (const extra of jobs) {
    const openA = smallSignal({ ...base, ...extra }, solveDC({ ...base, ...extra }));
    const shut = solveDC({ ...base, ...extra, rf: 10e3 });
    const shutA = smallSignal({ ...base, ...extra, rf: 10e3 }, shut);
    console.log("pair", extra.polarity, extra.bias, shut.region, shut.vce, openA.avSource, shutA.avSource);
    if (shut.region === "active" && shutA.valid && openA.valid) {
      check(`10k lowers gain ${extra.polarity} ${extra.bias}`, Math.abs(shutA.avSource) < Math.abs(openA.avSource) * 0.8);
    }
  }
}

// Re = 0 still inverts and a strong Rf does not throw the collector off the rails.
{
  const a = analyze({ ...base, re: 0, rf: 15e3, vin: 0.02 });
  console.log("re0 rf", a.q.region, a.q.ic, a.q.vce, a.ac.avSource, a.swing, a.open && a.open.ac.avSource);
  check("re0 with rf finite samples", a.samples.every((s) => Number.isFinite(s.vc) && s.vc >= -0.03 && s.vc <= 12.03));
  if (a.ac.valid && a.open.ac.valid) {
    check("re0 strong rf below open gain", Math.abs(a.ac.avSource) < Math.abs(a.open.ac.avSource));
  }
}

// Continuity: 100 MΩ is almost the open stage.
{
  const nearOpen = solveDC({ ...base, rf: 1e8 });
  const opened = solveDC(base);
  near(nearOpen.ic, opened.ic, opened.ic * 0.01, "100M ic near open");
  const acN = smallSignal({ ...base, rf: 1e8 }, nearOpen);
  const acO = smallSignal(base, opened);
  near(acN.avSource, acO.avSource, Math.abs(acO.avSource) * 0.01, "100M gain near open");
}

// Open RL, Rx, and Rg match the circuit with those resistors omitted.
{
  const omitted = analyze(base);
  const opened = analyze({ ...base, rl: Infinity, rx: Infinity, rg: Infinity });
  const huge = analyze({ ...base, rl: 1e15, rg: 1e15, rx: 0 });
  near(opened.q.ic, omitted.q.ic, 0, "open extras ic matches omitted");
  near(opened.q.vc, omitted.q.vc, 0, "open extras vc matches omitted");
  near(opened.ac.avSource, omitted.ac.avSource, 0, "open extras gain matches omitted");
  near(opened.ac.dicDvce, omitted.ac.dicDvce, 0, "open extras slope matches omitted");
  near(huge.q.ic, omitted.q.ic, 0, "huge RL and Rg, and a short Rx, match omitted");
  near(huge.ac.avSource, omitted.ac.avSource, 0, "huge extras gain matches omitted");
  const withRf = analyze({ ...base, rf: 47e3 });
  const withRfOpen = analyze({ ...base, rf: 47e3, rl: Infinity, rx: Infinity, rg: Infinity });
  near(withRfOpen.ac.avSource, withRf.ac.avSource, 0, "open extras keep the Rf stage");
  near(withRfOpen.swing, withRf.swing, 0, "open extras keep the Rf swing");
}

function racOf(rc, rl) {
  return 1 / (1 / rc + 1 / rl);
}

// RL is AC-only. Heavier RL lowers gain, shrinks swing, and steepens the load line.
{
  const jobs = [
    base,
    { ...base, polarity: "pnp" },
    { ...base, bias: "divider", r1: 47e3, r2: 10e3, re: 1000 },
    { ...base, polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000 },
    { ...base, rf: 47e3 },
    { ...base, bypass: true },
    { ...base, rf: 47e3, bypass: true },
  ];
  for (const params of jobs) {
    const tag = `${params.polarity || "npn"} ${params.bias || "fixed"} rf=${params.rf || "open"} bypass=${Boolean(params.bypass)}`;
    const bare = analyze(params);
    let prev = Math.abs(bare.ac.avSource);
    let prevSlope = Math.abs(bare.ac.dicDvce);
    let prevSwing = bare.swing;
    for (const rl of [47e3, 10e3, 2.2e3, 470]) {
      const loaded = analyze({ ...params, rl });
      near(loaded.q.ic, bare.q.ic, 1e-12, `RL does not move Ic ${tag} rl=${rl}`);
      near(loaded.q.vc, bare.q.vc, 1e-9, `RL does not move Vc ${tag} rl=${rl}`);
      near(loaded.q.vb, bare.q.vb, 1e-9, `RL does not move Vb ${tag} rl=${rl}`);
      check(`RL lowers gain ${tag} rl=${rl}`, loaded.ac.valid && Math.abs(loaded.ac.avSource) < prev, loaded.ac.avSource);
      check(`RL steepens ${tag} rl=${rl}`, Math.abs(loaded.ac.dicDvce) > prevSlope * 1.01, loaded.ac.dicDvce);
      check(`RL shrinks swing ${tag} rl=${rl}`, loaded.swing < prevSwing, `${loaded.swing} vs ${prevSwing}`);
      const expect = -1 / racOf(params.rc || base.rc, rl);
      if (!params.rf && (params.bypass || (params.re ?? base.re) < 1)) {
        near(loaded.ac.dicDvce, expect, Math.abs(expect) * 0.002, `bypassed slope ${tag}`);
      }
      const sp = solveSample({ ...params, rl }, loaded.q, 1e-4);
      const sm = solveSample({ ...params, rl }, loaded.q, -1e-4);
      const fd = (sp.vc - sm.vc) / 2e-4;
      near(fd, loaded.ac.avSource, Math.abs(loaded.ac.avSource) * 0.08 + 0.05, `RL fd ${tag} rl=${rl}`);
      const z = solveSample({ ...params, rl }, loaded.q, 0);
      near(z.vc, loaded.q.vc, 0.01, `RL vin0 ${tag} rl=${rl}`);
      prev = Math.abs(loaded.ac.avSource);
      prevSlope = Math.abs(loaded.ac.dicDvce);
      prevSwing = loaded.swing;
    }
  }
}

// Rx, open as a wire, divides the source. A larger Rx lowers gain.
{
  const jobs = [
    base,
    { ...base, polarity: "pnp" },
    { ...base, bias: "divider", r1: 47e3, r2: 10e3, re: 1000 },
    { ...base, polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000 },
    { ...base, rf: 47e3 },
    { ...base, bypass: true },
  ];
  for (const params of jobs) {
    const tag = `${params.polarity || "npn"} ${params.bias || "fixed"} rf=${params.rf || "open"} bypass=${Boolean(params.bypass)}`;
    const bare = analyze(params);
    let prev = Math.abs(bare.ac.avSource);
    for (const rx of [4.7e3, 22e3, 100e3]) {
      const fitted = analyze({ ...params, rx });
      check(`Rx lowers gain ${tag} rx=${rx}`, fitted.ac.valid && Math.abs(fitted.ac.avSource) < prev * 0.98, fitted.ac.avSource);
      check(`Rx still inverts ${tag} rx=${rx}`, fitted.ac.avSource < 0);
      const sp = solveSample({ ...params, rx }, fitted.q, 1e-4);
      const sm = solveSample({ ...params, rx }, fitted.q, -1e-4);
      const fd = (sp.vc - sm.vc) / 2e-4;
      near(fd, fitted.ac.avSource, Math.abs(fitted.ac.avSource) * 0.1 + 0.05, `Rx fd ${tag} rx=${rx}`);
      const z = solveSample({ ...params, rx }, fitted.q, 0);
      near(z.vc, fitted.q.vc, 0.02, `Rx vin0 vc ${tag} rx=${rx}`);
      near(z.ic, fitted.q.ic, Math.max(2e-5, fitted.q.ic * 0.02), `Rx vin0 ic ${tag} rx=${rx}`);
      if (!params.rf) {
        const npn = (params.polarity || "npn") === "npn";
        const iSeen = npn
          ? (fitted.q.vthSeen - fitted.q.vb) / fitted.q.rthSeen
          : (fitted.q.vb - fitted.q.vthSeen) / fitted.q.rthSeen;
        near(iSeen, fitted.q.ib, Math.abs(fitted.q.ib) * 1e-3 + 1e-9, `Rx kcl ${tag} rx=${rx}`);
      }
      prev = Math.abs(fitted.ac.avSource);
    }
    const lighter = analyze({ ...params, rx: 2.2e3 });
    const heavier = analyze({ ...params, rx: 47e3 });
    check(`lowering Rx raises gain ${tag}`, Math.abs(lighter.ac.avSource) > Math.abs(heavier.ac.avSource));
  }
}

// Rg loads the bias network in both modes, and the signal.
{
  const fixed = analyze(base);
  const loaded = analyze({ ...base, rg: 100e3 });
  check("Rg pulls NPN fixed current down", loaded.q.ic < fixed.q.ic * 0.5);
  check("Rg lowers the NPN tap", loaded.q.vthSeen < fixed.q.vth * 0.2);
  check("Rg lowers NPN gain", Math.abs(loaded.ac.avSource) < Math.abs(fixed.ac.avSource));
  const div = analyze({ ...base, bias: "divider", r1: 47e3, r2: 10e3, re: 1000 });
  const divLoad = analyze({ ...base, bias: "divider", r1: 47e3, r2: 10e3, re: 1000, rg: 10e3 });
  check("Rg moves divider current", Math.abs(divLoad.q.ic - div.q.ic) / div.q.ic > 0.2);
  check("Rg lowers divider tap", divLoad.q.vthSeen < div.q.vth * 0.7);
  const pnp = analyze({ ...base, polarity: "pnp" });
  const pnpLoad = analyze({ ...base, polarity: "pnp", rg: 2e6 });
  check("Rg moves PNP fixed current", Math.abs(pnpLoad.q.ic - pnp.q.ic) / pnp.q.ic > 0.05);
  const pnpDiv = analyze({ ...base, polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000 });
  const pnpDivLoad = analyze({ ...base, polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000, rg: 47e3 });
  check("Rg moves PNP divider current", Math.abs(pnpDivLoad.q.ic - pnpDiv.q.ic) / pnpDiv.q.ic > 0.05);
  check("Rg lowers PNP divider tap", pnpDivLoad.q.vthSeen < pnpDiv.q.vth);
  for (const params of [
    { ...base, rg: 220e3 },
    { ...base, polarity: "pnp", rg: 2e6 },
    { ...base, bias: "divider", r1: 47e3, r2: 10e3, re: 1000, rg: 47e3 },
    { ...base, polarity: "pnp", bias: "divider", r1: 10e3, r2: 47e3, re: 1000, rg: 100e3, rf: 100e3 },
  ]) {
    const qq = solveDC(params);
    if (qq.region !== "active") continue;
    const acb = smallSignal(params, qq);
    const sp = solveSample(params, qq, 1e-4);
    const sm = solveSample(params, qq, -1e-4);
    near((sp.vc - sm.vc) / 2e-4, acb.avSource, Math.abs(acb.avSource) * 0.1 + 0.05, `Rg fd ${params.polarity} ${params.bias}`);
    check("Rg still inverts", acb.avSource < 0);
  }
}

// Combined extras stay on the rails for both polarities.
for (const polarity of ["npn", "pnp"]) {
  for (const bias of ["fixed", "divider"]) {
    const divider = bias === "divider"
      ? (polarity === "npn" ? { r1: 47e3, r2: 10e3, re: 1000 } : { r1: 10e3, r2: 47e3, re: 1000 })
      : { rb: 1e6, re: 470 };
    for (const bypass of [false, true]) {
      const a = analyze({
        ...base, polarity, bias, bypass, ...divider,
        rl: 2.2e3, rx: 10e3, rg: 220e3, rf: 100e3, vin: 0.05,
      });
      const bad = a.samples.filter((s) => s.vc < -0.05 || s.vc > 12.05 || s.vce < -0.05 || !Number.isFinite(s.vc));
      check(`rails extras ${polarity} ${bias} bypass=${bypass}`, bad.length === 0, bad[0]);
    }
  }
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
