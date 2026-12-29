import assert from "node:assert/strict";
import test from "node:test";
import { getSampleResearchResult, getSampleStrategyScript, SAMPLE_WORKSPACE_NAME } from "../src/lib/workspaces/sample-workspace";
import { sha256 } from "../src/lib/local-research/dataset";

test("sample workspace labels accurately match SMA rolling mean source and preserve dataset hash", async () => {
  const result = getSampleResearchResult();
  const script = getSampleStrategyScript();

  assert.match(result.source, /rolling\(5\)\.mean\(\)/);
  assert.match(result.source, /rolling\(15\)\.mean\(\)/);
  assert.match(SAMPLE_WORKSPACE_NAME, /SMA Crossover/);
  assert.match(result.name, /SMA Crossover/);
  assert.match(script.name, /SMA crossover/);

  const computedHash = await sha256(JSON.stringify(result.dataset.bars.map(b => [b.t, b.o, b.h, b.l, b.c, b.v])));
  assert.equal(computedHash, result.dataset.hash);
});
