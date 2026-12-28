import test from "node:test";
import assert from "node:assert/strict";
import { createStudy, migrateStudy, validateStudy } from "../src/lib/indicator-library";
import { evaluateIndicator, evaluateIndicatorTail } from "../src/lib/chart/indicators/evaluators";

const bars = Array.from({ length: 6 }, (_, index) => ({ t: Date.UTC(2025, 0, 1, 0, index), o: index + 1, h: index + 2, l: index, c: index + 1, v: 10 }));

test("legacy indicator instances migrate without changing stable identity", () => {
  const migrated = migrateStudy({ id: "saved-bb", presetId: "bollinger20", name: "Saved BB", kind: "bollinger", period: 3, multiplier: 1.5, color: "#123456", visible: false });
  assert.ok(migrated);
  assert.equal(migrated.id, "saved-bb");
  assert.deepEqual(migrated.inputs, { length: 3, multiplier: 1.5 });
  assert.equal(migrated.outputs.length, 3);
  assert.ok(migrated.outputs.every(output => output.color === "#123456"));
  assert.equal(migrated.enabled, false);
  validateStudy(migrated);
});

test("duplicate indicator settings remain structurally independent", () => {
  const original = createStudy("bollinger20", "one");
  const duplicate = { ...original, id: "two", inputs: { ...original.inputs }, outputs: original.outputs.map(output => ({ ...output })) };
  duplicate.inputs.length = 50; duplicate.outputs[0].color = "#ffffff";
  assert.equal(original.inputs.length, 20);
  assert.notEqual(original.outputs[0].color, duplicate.outputs[0].color);
});

test("multi-output evaluators align results to the supplied replay boundary", () => {
  const study = createStudy("bollinger20"); study.inputs.length = 3;
  const result = evaluateIndicator(study, bars.slice(0, 4), "UTC");
  assert.deepEqual(result.map(output => output.id), ["middle", "upper", "lower"]);
  assert.ok(result.every(output => output.values.length === 4));
  assert.equal(result[0].values[1], null);
  assert.equal(result[0].values[2], 2);
});

test("evaluateIndicatorTail matches full evaluateIndicator on same-bar update and new-bar append across all studies including DST VWAP", () => {
  // Span America/New_York midnight + US DST spring-forward (2025-03-09 07:00 UTC)
  const dstBars = Array.from({ length: 30 }, (_, i) => ({
    t: Date.UTC(2025, 2, 8, 22, 0) + i * 3600_000,
    o: 100 + i * 0.5,
    h: 102 + i * 0.5,
    l: 99 + i * 0.5,
    c: 101 + (i % 4) - 1,
    v: 15 + (i % 7) * 5,
  }));
  const presets = ["sma20", "ema20", "wma20", "vwma20", "vwap", "donchian20", "bollinger20"] as const;
  for (const preset of presets) {
    const study = createStudy(preset);
    if ("length" in study.inputs) study.inputs.length = 5;
    for (const tz of ["UTC", "America/New_York"] as const) {
      // Initial window
      const base = dstBars.slice(0, 28);
      // Same-bar tick mutation
      const sameBar = base.map((b, idx) => idx === base.length - 1 ? { ...b, c: b.c + 3, h: b.h + 4, v: b.v + 20 } : b);
      const expectedSame = evaluateIndicator(study, sameBar, tz);
      const tailSame = evaluateIndicatorTail(study, sameBar, tz);
      assert.deepEqual(
        tailSame.map(o => ({ id: o.id, value: o.value })),
        expectedSame.map(o => ({ id: o.id, value: o.values.at(-1) ?? null })),
        `same-bar mismatch for ${preset} (${tz})`,
      );

      // New-bar append across midnight / DST
      const newBar = dstBars.slice(0, 29);
      const expectedAppend = evaluateIndicator(study, newBar, tz);
      const tailAppend = evaluateIndicatorTail(study, newBar, tz);
      assert.deepEqual(
        tailAppend.map(o => ({ id: o.id, value: o.value })),
        expectedAppend.map(o => ({ id: o.id, value: o.values.at(-1) ?? null })),
        `append mismatch for ${preset} (${tz})`,
      );
    }
  }
});
