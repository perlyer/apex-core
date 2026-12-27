import assert from "node:assert/strict";
import {
  DEMO_BASELINE_CSV,
  DEMO_BOOSTED_CSV,
  parseFrametimeCsv,
} from "../src/lib/frametimeParser.ts";

// 1. PresentMon demo captures
const base = parseFrametimeCsv(DEMO_BASELINE_CSV, "baseline.csv");
const boost = parseFrametimeCsv(DEMO_BOOSTED_CSV, "boosted.csv");

assert.equal(base.sourceColumn, "MsBetweenPresents");
assert.equal(base.frameCount, 180);
assert.equal(base.curveMs.length, 120);
assert.ok(base.avgFps > 100 && base.avgFps < 300, `Unexpected base avgFps: ${base.avgFps}`);
assert.ok(boost.low1Fps > base.low1Fps, "Boosted 1% Low should exceed baseline");
assert.ok(boost.low01Fps > base.low01Fps, "Boosted 0.1% Low should exceed baseline");
assert.ok(base.stutterCount > boost.stutterCount, "Baseline should have more stutters");

// 2. Semicolon-delimited RTSS / Afterburner CSV with decimal comma
const rtssCsv = [
  "Frametime;FPS",
  ...Array.from({ length: 20 }, (_, i) => `${(i === 5 ? 25.4 : 4.2).toFixed(2).replace(".", ",")};238`),
].join("\n");
const rtss = parseFrametimeCsv(rtssCsv, "rtss.csv");
assert.equal(rtss.sourceColumn, "Frametime");
assert.equal(rtss.frameCount, 20);
assert.ok(rtss.stutterCount >= 1);

// 3. Invalid CSV rejected cleanly
assert.throws(() => parseFrametimeCsv("foo,bar\n1,2\n3,4", "bad.csv"), /Unsupported CSV format/);
assert.throws(
  () => parseFrametimeCsv("MsBetweenPresents\n4.2\n4.3", "short.csv"),
  /Not enough valid frame-time samples/
);

console.log(
  `frametimeParser tests PASS (base 1% Low=${base.low1Fps.toFixed(1)}, boost 1% Low=${boost.low1Fps.toFixed(1)})`
);
