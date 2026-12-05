import { analyze, solveDC, solveSample, smallSignal } from "./sim.js";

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

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
