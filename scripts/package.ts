/**
 * Builds the publishable npm package: one bundled server file, the built web app, the catalog, the engine lock,
 * THIRD_PARTY_NOTICES.txt and a package.json for insula-studio. Run `npm run build` first.
 * Usage: npm run package [-- <outDir>]   (default dist-pkg; then `cd dist-pkg && npm pack` or `npm publish --access public`)
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const out = resolve(repo, process.argv[2] ?? 'dist-pkg');
if (repo.startsWith(out)) {
  console.error(`Refusing to write the package to ${out}: emptying it would delete the repo.`);
  process.exit(1);
}
// The folder is emptied first, so only a new folder or an earlier package output may be used.
const outPkg = join(out, 'package.json');
if (existsSync(out) && readdirSync(out).length && !(existsSync(outPkg) && JSON.parse(readFileSync(outPkg, 'utf8')).name === 'insula-studio')) {
  console.error(`Refusing to write the package to ${out}: it is not empty and does not hold an earlier Insula package.`);
  process.exit(1);
}
const web = join(repo, 'apps/web/dist');
if (!existsSync(join(web, 'index.html'))) {
  console.error('apps/web/dist is missing. Run npm run build first.');
  process.exit(1);
}
const server = JSON.parse(readFileSync(join(repo, 'apps/server/package.json'), 'utf8'));
const root = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const external = Object.keys(server.dependencies).filter((d) => !d.startsWith('@graymatterlabs/') && d !== 'tsx');

// Third-party notices. Bundled into web/: apps/web's production deps and packages/core's (the web build inlines
// core, and with it zod, which apps/web does not declare). The fonts come from the @fontsource packages. The server's
// runtime deps are not bundled (all external) but ship as this package's dependencies, so they are listed too.
type Dep = { version?: string; path?: string; license?: unknown; missing?: boolean; peerDependenciesMeta?: Record<string, { optional?: boolean }>; dependencies?: Record<string, Dep> };
const allowed = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'OFL-1.1', 'BlueOak-1.0.0', 'CC0-1.0']);
let ls: string;
try {
  // A fixed command through a shell: npm is npm.cmd on Windows.
  ls = execFileSync('npm ls --omit=dev --all --long --json -w apps/web -w packages/core -w apps/server', { shell: true, cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
} catch (e) {
  ls = (e as { stdout?: string }).stdout ?? ''; // npm ls exits 1 on any tree problem (an unmet optional peer is enough) but still prints the tree
}
const ws: Record<string, Dep> = JSON.parse(ls || '{}').dependencies ?? {};
const notices = new Map<string, Dep & { name: string }>();
const walk = (deps: Record<string, Dep> = {}, peerMeta: Dep['peerDependenciesMeta'] = {}) => {
  for (const [name, d] of Object.entries(deps)) {
    // Skip what is not installed (npm lists the unmet optional peers date-fns, @date-fns/tz, immer, remix) and optional peers.
    if (d.missing || !d.path || peerMeta[name]?.optional) continue;
    if (!name.startsWith('@graymatterlabs/')) notices.set(`${name}@${d.version}`, { ...d, name });
    walk(d.dependencies, d.peerDependenciesMeta);
  }
};
const wsNode = (n: string): Dep => ws[n] ?? (console.error(`npm ls did not list ${n}. Run npm ci first.`), process.exit(1));
walk(wsNode('@graymatterlabs/insula-web').dependencies);
walk(wsNode('@graymatterlabs/core').dependencies);
walk(Object.fromEntries(Object.entries(wsNode('@graymatterlabs/insula-server').dependencies ?? {}).filter(([n]) => external.includes(n))));
const spdx = (l: unknown) => (typeof l === 'object' && l ? (l as { type?: string }).type : (l as string | undefined));
// "A OR B" passes when one side is allowed; AND and WITH add conditions, so they never pass on their own.
const licenseOk = (l?: string) => !!l && !/\b(AND|WITH)\b/.test(l) && l.replace(/[()]/g, '').split(/\s+OR\s+/).some((x) => allowed.has(x.trim()));
const bad = [...notices].filter(([, d]) => !licenseOk(spdx(d.license)));
if (bad.length) {
  console.error(`License missing or not allowed (allowed: ${[...allowed].join(', ')}):\n${bad.map(([k, d]) => `  ${k}: ${spdx(d.license) ?? 'none'}`).join('\n')}`);
  process.exit(1);
}
const rule = (c: string) => c.repeat(80);
const entries = [...notices].sort(([a], [b]) => a.localeCompare(b)).map(([key, d]) => {
  const files = readdirSync(d.path!, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice)/i.test(f.name)).map((f) => f.name).sort();
  const text = files.map((f) => readFileSync(join(d.path!, f), 'utf8').trim()).join(`\n\n${rule('-')}\n\n`);
  return `${rule('=')}\n${key}\nLicense: ${spdx(d.license)}\n${rule('-')}\n\n${text || `(The package ships no license file. Its package.json declares ${spdx(d.license)}.)`}\n`;
});
const counts: Record<string, number> = {};
for (const d of notices.values()) counts[spdx(d.license)!] = (counts[spdx(d.license)!] ?? 0) + 1;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });

await build({
  entryPoints: [join(repo, 'apps/server/src/main.ts')],
  outfile: join(out, 'server/main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external,
  legalComments: 'none',
  logLevel: 'warning',
});

writeFileSync(
  join(out, 'bin/insula.mjs'),
  `#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(\`Insula needs Node 22.13 or newer. You have \${process.versions.node}.\`);
  process.exit(1);
}
// node:sqlite is stable enough for Insula's use; keep its experimental notice out of the start banner.
const emit = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
await import('../server/main.mjs');
`,
  { mode: 0o755 },
);

cpSync(web, join(out, 'web'), { recursive: true });
cpSync(join(repo, 'catalog'), join(out, 'catalog'), { recursive: true });
for (const f of ['engines.lock.json', 'LICENSE', 'README.md', 'SAFETY.md', 'ACCEPTABLE_USE.md', 'MODEL_LICENSES.md', 'TRADEMARKS.md', 'CHANGELOG.md']) {
  if (existsSync(join(repo, f))) cpSync(join(repo, f), join(out, f));
}

// The header wording is a DRAFT until a person approves it; then drop the DRAFT line.
writeFileSync(
  join(out, 'THIRD_PARTY_NOTICES.txt'),
  `DRAFT: wording pending review.

THIRD-PARTY SOFTWARE NOTICES: insula-studio ${root.version}

Insula is licensed under the Apache License 2.0 (see LICENSE). This package also contains third-party software
bundled into web/ and fonts in web/assets/. Each component is listed below with its version, its license, and the
license text and copyright notices it was distributed with. Those components remain under their own licenses.
The server dependencies listed in package.json are installed separately by npm; they are listed here too and
include their own license files. Engine builds (llama.cpp, stable-diffusion.cpp) and AI models that Insula
downloads at your request are not part of this package and are governed by their own licenses (see
MODEL_LICENSES.md). This file is generated by scripts/package.ts. Do not edit it by hand.

${notices.size} components: ${Object.entries(counts).sort(([, a], [, b]) => b - a).map(([l, n]) => `${l} ${n}`).join(', ')}

${entries.join('\n')}`,
);

const deps: Record<string, string> = {};
for (const d of external) deps[d] = server.dependencies[d];
const core = JSON.parse(readFileSync(join(repo, 'packages/core/package.json'), 'utf8'));
for (const [d, v] of Object.entries(core.dependencies ?? {})) deps[d] ??= v as string;

writeFileSync(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name: 'insula-studio',
      version: root.version,
      description: root.description,
      license: 'Apache-2.0',
      type: 'module',
      bin: { insula: 'bin/insula.mjs' },
      engines: { node: '>=22.13' },
      repository: { type: 'git', url: 'git+https://github.com/graymatterlabs61/insula.git' },
      homepage: 'https://github.com/graymatterlabs61/insula',
      bugs: { url: 'https://github.com/graymatterlabs61/insula/issues' },
      keywords: ['local-ai', 'stable-diffusion', 'llama.cpp', 'image-generation', 'llm', 'lora', 'inpainting'],
      files: ['bin', 'server', 'web', 'catalog', 'engines.lock.json', '*.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt'],
      dependencies: Object.fromEntries(Object.entries(deps).sort()),
      // Safety Pack runtime (onnxruntime-node, sharp). Loaded with require at run time, so never bundled;
      // optional because native builds can fail to install, and the gate fails closed without them.
      optionalDependencies: server.optionalDependencies ?? {},
    },
    null,
    2,
  ) + '\n',
);
console.log(`Wrote ${out} (notices: ${notices.size} components)`);
