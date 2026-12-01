/** 跑全部自测：node scripts/selftest/run-all.mjs（先 build） */
for (const f of ['./functions.test.mjs', './actions.test.mjs', './function-props.test.mjs', './aggregate.test.mjs', './fullflow.test.mjs', './ai-modeling.test.mjs', './scope.test.mjs', './automation.test.mjs', './ai-builder.test.mjs', './simulation.test.mjs', './pipeline.test.mjs', './ontology-official.test.mjs', './chat.test.mjs']) {
  await import(f)
}
console.log('\n全部通过')
