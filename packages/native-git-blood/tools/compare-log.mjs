// getLog in several builds of the module: same answers, and the median time of each.
// usage: bun tools/compare-log.mjs <repo> <index.js or .node>...
import { createRequire } from 'module';
import { resolve } from 'path';

const require = createRequire(import.meta.url);
const [repo, ...files] = process.argv.slice(2);
const mods = files.map((f) => ({ name: f, mod: require(resolve(f)), ms: [], answer: '' }));
const median = (ms) => ms.toSorted((a, b) => a - b)[ms.length >> 1]?.toFixed(2);

for (const limit of [20, 100, 500, 100_000]) {
  for (const m of mods) m.ms = [];
  for (let i = 0; i < (limit > 500 ? 15 : 41); i++) {
    for (const m of mods) {
      const start = performance.now();
      const log = await m.mod.getLog(repo, limit);
      m.ms.push(performance.now() - start);
      m.answer = JSON.stringify(log);
    }
  }
  const same = mods.every((m) => m.answer === mods[0]?.answer);
  console.log(`${limit} commits, same answer: ${same}`);
  for (const m of mods) console.log(`  ${median(m.ms)} ms  ${m.name}`);
}
