import {runBrowserProbe} from './sandbox';

if (import.meta.main) {
  const [name, baseline, candidate, ...rest] = Bun.argv.slice(2);
  const version = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  if (name !== 'switch-controlled' || !baseline || !candidate || rest.length || ![baseline, candidate].every(v => version.test(v))) {
    console.error('Usage: bun run probe:upstream switch-controlled <baseline Ark UI version> <candidate Ark UI version>');
    process.exit(2);
  }
  const dir = new URL('../probes/switch-controlled/', import.meta.url);
  const [app, probe] = await Promise.all(['app.tsx', 'probe.mjs'].map(file => Bun.file(new URL(file, dir)).text()));
  for (const [label, ark] of [['baseline', baseline], ['candidate', candidate]]) {
    console.log(`\n## ${label}: @ark-ui/react ${ark}`);
    const result = await runBrowserProbe({'@ark-ui/react': ark, react: '19.3.1', 'react-dom': '19.3.1'}, app, probe);
    console.log(result.log);
    if (result.status !== 'pass') process.exitCode = 1;
  }
}
