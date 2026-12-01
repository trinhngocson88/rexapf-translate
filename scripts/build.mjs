// Build extension vào dist/extension bằng esbuild. Dùng: node scripts/build.mjs [--watch] [--zip]
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src/extension');
const out = join(root, 'dist/extension');
const watch = process.argv.includes('--watch');
const zip = process.argv.includes('--zip');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const copyStatic = () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  cpSync(join(src, 'icons'), join(out, 'icons'), { recursive: true, filter: (f) => !f.endsWith('.svg') });
  cpSync(join(src, 'ui.css'), join(out, 'ui.css'));
  mkdirSync(join(out, 'popup'), { recursive: true });
  mkdirSync(join(out, 'options'), { recursive: true });
  cpSync(join(src, 'popup/popup.html'), join(out, 'popup/popup.html'));
  cpSync(join(src, 'options/options.html'), join(out, 'options/options.html'));
  cpSync(join(src, 'offscreen/offscreen.html'), join(out, 'offscreen/offscreen.html'));
};

const common = { bundle: true, target: 'chrome116', sourcemap: watch ? 'inline' : false, minify: !watch, logLevel: 'info' };
const builds = [
  { entryPoints: { 'page-hook': join(src, 'page-hook.ts'), 'x-hook': join(src, 'x-hook.ts'), 'xhs-hook': join(src, 'xhs-hook.ts'), 'douyin-hook': join(src, 'douyin-hook.ts'), content: join(src, 'content.ts') }, format: 'iife', outdir: out },
  {
    entryPoints: {
      background: join(src, 'background.ts'),
      'popup/popup': join(src, 'popup/popup.ts'),
      'options/options': join(src, 'options/options.ts'),
      'offscreen/offscreen': join(src, 'offscreen/offscreen.ts'),
    },
    format: 'esm',
    outdir: out,
  },
];

copyStatic();
if (watch) {
  for (const b of builds) await (await esbuild.context({ ...common, ...b })).watch();
  console.log('Đang theo dõi thay đổi…');
} else {
  for (const b of builds) await esbuild.build({ ...common, ...b });
  if (zip) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const file = join(root, `dist/rexapf-translate-${pkg.version}.zip`);
    rmSync(file, { force: true });
    execSync(`cd "${out}" && zip -qr "${file}" .`);
    console.log('Đã tạo', file);
  }
}
