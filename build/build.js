#!/usr/bin/env node
'use strict';
/**
 * Воспроизводимая сборка поставок (раздел 9 ТЗ).
 *
 *   node build/build.js all     — все три поставки и контрольные суммы
 *   node build/build.js win     — OpenDataConverter-<версия>-windows-x64.zip
 *   node build/build.js linux   — OpenDataConverter-<версия>-linux-x86_64.tar.gz и .AppImage
 *   node build/build.js checksums — пересчитать dist/SHA256SUMS.txt для уже собранных поставок
 *
 * Сборка выполняется на Linux x86-64. Нужны: Node.js 20+, npm ci, gcc (статическая
 * сборка запускающего файла), unzip, tar, gzip, mksquashfs (пакет squashfs-tools).
 * Дистрибутивы Electron загружаются с GitHub и сверяются с контрольными суммами
 * из пакета electron, зафиксированного в package-lock.json.
 *
 * Все три поставки содержат один и тот же каталог приложения resources/app,
 * поэтому формируют одинаковые выходные данные.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const lock = require(path.join(ROOT, 'package-lock.json'));
const cfg = require('./config.json');

const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'stage');
const CACHE = path.join(ROOT, 'build', 'cache');
const EPOCH = cfg.sourceDateEpoch;
const VERSION = pkg.version;
const NAME = cfg.productName;

const WIN_DIR = `${NAME}-${VERSION}-windows-x64`;
const LINUX_DIR = `${NAME}-${VERSION}-linux-x86_64`;
const ARTIFACTS = {
  win: `${WIN_DIR}.zip`,
  tar: `${LINUX_DIR}.tar.gz`,
  appimage: `${LINUX_DIR}.AppImage`,
};

const log = (text) => console.log(`[сборка] ${text}`);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run = (cmd, args, opts) => execFileSync(cmd, args, Object.assign({ stdio: ['ignore', 'pipe', 'inherit'] }, opts));

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (filter && !filter(s, entry)) continue;
    if (entry.isDirectory()) copyDir(s, d, filter);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function walk(dir, out = [], base = dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push({ rel: path.relative(base, p), abs: p, dir: true });
      walk(p, out, base);
    } else if (entry.isFile()) {
      out.push({ rel: path.relative(base, p), abs: p, dir: false });
    }
  }
  return out;
}

/** Единые права и время изменения — чтобы архивы не зависели от машины сборки. */
function normalizeTree(dir) {
  const when = new Date(EPOCH * 1000);
  for (const item of walk(dir)) {
    const mode = fs.statSync(item.abs).mode;
    fs.chmodSync(item.abs, item.dir || mode & 0o111 ? 0o755 : 0o644);
    fs.utimesSync(item.abs, when, when);
  }
  fs.utimesSync(dir, when, when);
}

// ── Каталог приложения (общий для всех поставок) ────────────────────────

function renderUserGuide() {
  const { marked } = require('marked');
  const docsDir = path.join(ROOT, 'docs');
  const md = fs.readFileSync(path.join(docsDir, 'USER_GUIDE.md'), 'utf8');
  const mime = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' };
  const body = marked.parse(md, { gfm: true }).replace(/<img([^>]*?)\ssrc="([^"]+)"([^>]*)>/g, (tag, pre, src, post) => {
    if (/^(data:|https?:)/i.test(src)) return tag;
    const imgPath = path.resolve(docsDir, src);
    if (!fs.existsSync(imgPath)) return tag;
    const ext = path.extname(imgPath).toLowerCase();
    const type = mime[ext];
    if (!type) return tag;
    const b64 = fs.readFileSync(imgPath).toString('base64');
    return `<img${pre} src="data:${type};base64,${b64}"${post}>`;
  });
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:">
<title>Конвертер открытых данных — инструкция пользователя</title>
<style>
body { font: 16px/1.55 "Segoe UI", system-ui, "Noto Sans", "DejaVu Sans", Arial, sans-serif; color: #1b2330; background: #fff; max-width: 52rem; margin: 0 auto; padding: 1.5rem; }
h1 { font-size: 1.6rem; } h2 { font-size: 1.25rem; margin-top: 2rem; border-bottom: 1px solid #d5d9e0; padding-bottom: .25rem; } h3 { font-size: 1.05rem; margin-top: 1.5rem; }
code { font-family: ui-monospace, Consolas, "DejaVu Sans Mono", monospace; font-size: .875em; background: #f0f2f6; padding: .1em .3em; border-radius: 4px; }
pre { background: #f0f2f6; padding: .75rem 1rem; border-radius: 6px; overflow: auto; } pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: .9rem; } th, td { border: 1px solid #d5d9e0; padding: .4rem .6rem; text-align: left; vertical-align: top; } th { background: #f0f2f6; }
img { max-width: 100%; height: auto; border: 1px solid #d5d9e0; border-radius: 6px; margin: .75rem 0; display: block; }
a { color: #164a96; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

function productionPackages() {
  return Object.entries(lock.packages)
    .filter(([key, info]) => key.startsWith('node_modules/') && !info.dev && !info.devOptional && !info.optional)
    .map(([key, info]) => ({ key, name: key.replace(/^.*node_modules\//, ''), version: info.version, license: info.license || '' }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}

function stageApp() {
  const app = path.join(STAGE, 'app');
  rmrf(app);
  fs.mkdirSync(app, { recursive: true });
  log('каталог приложения resources/app');
  fs.writeFileSync(
    path.join(app, 'package.json'),
    JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, license: pkg.license, main: pkg.main }, null, 2) + '\n'
  );
  copyDir(path.join(ROOT, 'src'), path.join(app, 'src'));
  fs.mkdirSync(path.join(app, 'build', 'icon'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'build', 'icon', 'icon-256.png'), path.join(app, 'build', 'icon', 'icon-256.png'));
  fs.mkdirSync(path.join(app, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(app, 'docs', 'USER_GUIDE.html'), renderUserGuide());
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(app, 'LICENSE'));

  // Зависимости времени выполнения — строго по package-lock.json.
  const skip = /(\.map|\.min\.js|\.mjs|\.d\.ts|\.d\.mts|\.d\.cts|\.md|\.markdown|\.flow|bower\.json|\.eslintrc.*|\.npmignore|tsconfig\.json)$/i;
  const notices = ['Сторонние компоненты в составе приложения', '==========================================', ''];
  for (const p of productionPackages()) {
    const src = path.join(ROOT, p.key);
    if (!fs.existsSync(src)) throw new Error(`Не установлен пакет ${p.key}: выполните npm ci`);
    copyDir(src, path.join(app, p.key), (file, entry) => {
      if (entry.isDirectory()) return !['test', 'tests', 'bin', 'types', '.github', 'node_modules'].includes(entry.name) || file.includes(path.join('ajv', 'dist'));
      if (/licen[sc]e|notice|copying/i.test(entry.name)) return true;
      if (p.name === 'xlsx' && /^xlsx(worker)?\.(js|mjs)$/.test(entry.name) && entry.name !== 'xlsx.js') return false;
      if (p.name === 'xlsx' && /dist/.test(file) && !/cpexcel\.js$|LICENSE$/.test(entry.name)) return false;
      return !skip.test(entry.name);
    });
    const meta = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
    notices.push(`${meta.name} ${meta.version} — лицензия ${meta.license || p.license || 'см. файл лицензии'}`);
    const lic = fs.readdirSync(src).find((n) => /^licen[sc]e/i.test(n));
    if (lic) notices.push('', fs.readFileSync(path.join(src, lic), 'utf8').trim(), '');
    notices.push('------------------------------------------', '');
  }
  notices.push(`Electron ${cfg.electronVersion} — лицензия MIT; лицензии Chromium и входящих библиотек — в файлах LICENSE и LICENSES.chromium.html рядом с исполняемым файлом.`);
  notices.push('Среда выполнения AppImage (type2-runtime) — лицензия MIT.', '');
  fs.writeFileSync(path.join(app, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n'));
  return app;
}

// ── Electron ─────────────────────────────────────────────────────────────

async function electronZip(platform) {
  const { downloadArtifact } = require('@electron/get');
  const checksums = require(path.join(ROOT, 'node_modules', 'electron', 'checksums.json'));
  log(`Electron ${cfg.electronVersion} для ${platform}-x64 (проверка SHA-256)`);
  // Загрузка с GitHub может оборваться: повторяем до трёх раз, файл принимается только при совпадении SHA-256.
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await downloadArtifact({
        version: cfg.electronVersion,
        platform,
        arch: 'x64',
        artifactName: 'electron',
        cacheRoot: CACHE,
        checksums,
      });
    } catch (e) {
      lastError = e;
      log(`загрузка не удалась (попытка ${attempt} из 3): ${e.message}`);
    }
  }
  throw lastError;
}

function unpackElectron(zip, dir) {
  rmrf(dir);
  fs.mkdirSync(dir, { recursive: true });
  run('unzip', ['-q', zip, '-d', dir]);
  rmrf(path.join(dir, 'resources', 'default_app.asar'));
  // Оставляем только нужные языковые пакеты Chromium.
  const locales = path.join(dir, 'locales');
  for (const name of fs.readdirSync(locales)) {
    if (!cfg.locales.includes(name.replace(/\.pak$/, ''))) rmrf(path.join(locales, name));
  }
}

function installApp(dir, app) {
  copyDir(app, path.join(dir, 'resources', 'app'));
  fs.copyFileSync(path.join(app, 'docs', 'USER_GUIDE.html'), path.join(dir, 'USER_GUIDE.html'));
  fs.copyFileSync(path.join(app, 'THIRD-PARTY-NOTICES.txt'), path.join(dir, 'THIRD-PARTY-NOTICES.txt'));
  // Контрольные книги — рядом с приложением, чтобы сценарии из инструкции можно было повторить сразу.
  copyDir(path.join(ROOT, 'test', 'fixtures', 'samples'), path.join(dir, 'samples'));
}

// ── Windows ──────────────────────────────────────────────────────────────

function patchWindowsExe(exePath) {
  const PE = require('pe-library');
  const ResEdit = require('resedit');
  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(ROOT, 'build', 'icon', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  if (!groups.length) throw new Error('В electron.exe не найден ресурс значка');
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0].id, groups[0].lang, icon.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  const [major, minor, patch] = VERSION.split('.').map((n) => parseInt(n, 10) || 0);
  const language = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setFileVersion(major, minor, patch, 0, language.lang);
  vi.setProductVersion(major, minor, patch, 0, language.lang);
  vi.setStringValues(language, {
    ProductName: NAME,
    FileDescription: cfg.title,
    CompanyName: NAME,
    LegalCopyright: `${NAME} ${VERSION}. MIT License.`,
    OriginalFilename: `${NAME}.exe`,
    InternalName: NAME,
    FileVersion: VERSION,
    ProductVersion: VERSION,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

function zipDir(dir, rootName, outFile) {
  const yazl = require('yazl');
  const zip = new yazl.ZipFile();
  const mtime = new Date(EPOCH * 1000);
  for (const item of walk(dir)) {
    const name = `${rootName}/${item.rel.split(path.sep).join('/')}`;
    if (item.dir) zip.addEmptyDirectory(name, { mtime, mode: 0o40755 });
    else zip.addBuffer(fs.readFileSync(item.abs), name, { mtime, mode: 0o100644, compressionLevel: 9 });
  }
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outFile);
    out.on('close', resolve);
    out.on('error', reject);
    zip.outputStream.pipe(out);
    zip.end();
  });
}

async function buildWin(app) {
  const zip = await electronZip('win32');
  const dir = path.join(STAGE, 'win', WIN_DIR);
  unpackElectron(zip, dir);
  fs.renameSync(path.join(dir, 'electron.exe'), path.join(dir, `${NAME}.exe`));
  log('значок и сведения о версии в OpenDataConverter.exe');
  patchWindowsExe(path.join(dir, `${NAME}.exe`));
  installApp(dir, app);
  fs.writeFileSync(path.join(dir, 'README.txt'), fs.readFileSync(path.join(__dirname, 'windows', 'README.txt'), 'utf8').replace(/\{VERSION\}/g, VERSION).replace(/\r?\n/g, '\r\n'));
  normalizeTree(dir);
  const out = path.join(DIST, ARTIFACTS.win);
  rmrf(out);
  log(`архив ${ARTIFACTS.win}`);
  await zipDir(dir, WIN_DIR, out);
  return out;
}

// ── Linux ────────────────────────────────────────────────────────────────

function buildLauncher(outFile) {
  log('запускающий файл OpenDataConverter (статическая сборка gcc)');
  run('gcc', ['-O2', '-static', '-s', '-Wall', '-Wextra', '-Wl,--build-id=none', '-o', outFile, path.join(__dirname, 'linux', 'launcher.c')]);
  fs.chmodSync(outFile, 0o755);
}

async function buildLinux(app) {
  const zip = await electronZip('linux');
  const dir = path.join(STAGE, 'linux', LINUX_DIR);
  unpackElectron(zip, dir);
  fs.renameSync(path.join(dir, 'electron'), path.join(dir, `${NAME}-bin`));
  buildLauncher(path.join(dir, NAME));
  installApp(dir, app);
  fs.copyFileSync(path.join(ROOT, 'build', 'icon', 'icon-256.png'), path.join(dir, 'opendataconverter.png'));
  fs.copyFileSync(path.join(__dirname, 'linux', 'opendataconverter.desktop'), path.join(dir, 'opendataconverter.desktop'));
  fs.writeFileSync(path.join(dir, 'README.txt'), fs.readFileSync(path.join(__dirname, 'linux', 'README.txt'), 'utf8').replace(/\{VERSION\}/g, VERSION));
  normalizeTree(dir);

  // Папка с файлами.
  const tarOut = path.join(DIST, ARTIFACTS.tar);
  rmrf(tarOut);
  log(`архив ${ARTIFACTS.tar}`);
  const tar = run('tar', ['--sort=name', `--mtime=@${EPOCH}`, '--owner=0', '--group=0', '--numeric-owner', '--format=gnu', '-C', path.dirname(dir), '-cf', '-', LINUX_DIR], { maxBuffer: 1 << 30 });
  fs.writeFileSync(tarOut, run('gzip', ['-n', '-9'], { input: tar, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'] }));

  // AppImage: AppDir с AppRun, записью .desktop и значком.
  const appDir = path.join(STAGE, 'appimage', `${NAME}.AppDir`);
  rmrf(path.dirname(appDir));
  const payload = path.join(appDir, 'usr', 'lib', 'opendataconverter');
  copyDir(dir, payload);
  for (const item of walk(dir)) if (!item.dir) fs.chmodSync(path.join(payload, item.rel), fs.statSync(item.abs).mode & 0o777);
  for (const extra of ['opendataconverter.png', 'opendataconverter.desktop', 'README.txt', 'samples']) rmrf(path.join(payload, extra));
  fs.copyFileSync(path.join(__dirname, 'linux', 'AppRun'), path.join(appDir, 'AppRun'));
  fs.chmodSync(path.join(appDir, 'AppRun'), 0o755);
  fs.copyFileSync(path.join(__dirname, 'linux', 'opendataconverter.desktop'), path.join(appDir, 'opendataconverter.desktop'));
  fs.copyFileSync(path.join(ROOT, 'build', 'icon', 'icon-256.png'), path.join(appDir, 'opendataconverter.png'));
  fs.symlinkSync('opendataconverter.png', path.join(appDir, '.DirIcon'));
  fs.mkdirSync(path.join(appDir, 'usr', 'share', 'applications'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'linux', 'opendataconverter.desktop'), path.join(appDir, 'usr', 'share', 'applications', 'opendataconverter.desktop'));
  for (const size of [48, 64, 128, 256, 512]) {
    const iconDir = path.join(appDir, 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps');
    fs.mkdirSync(iconDir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'build', 'icon', `icon-${size}.png`), path.join(iconDir, 'opendataconverter.png'));
  }
  normalizeTree(appDir);

  const runtime = path.join(__dirname, 'appimage', 'runtime-x86_64');
  if (sha256(runtime) !== cfg.appimageRuntimeSha256) throw new Error('SHA-256 среды выполнения AppImage не совпадает с build/config.json');
  const squash = path.join(STAGE, 'appimage', 'payload.squashfs');
  log(`образ ${ARTIFACTS.appimage}`);
  run('mksquashfs', [appDir, squash, '-root-owned', '-noappend', '-comp', 'zstd', '-Xcompression-level', '19', '-b', '1M', '-all-time', String(EPOCH), '-mkfs-time', String(EPOCH), '-no-xattrs', '-quiet', '-no-progress'], {
    env: Object.assign({}, process.env, { SOURCE_DATE_EPOCH: undefined }),
  });
  const appImage = path.join(DIST, ARTIFACTS.appimage);
  rmrf(appImage);
  fs.writeFileSync(appImage, Buffer.concat([fs.readFileSync(runtime), fs.readFileSync(squash)]));
  fs.chmodSync(appImage, 0o755);
  rmrf(squash);
  return [tarOut, appImage];
}

// ── Контрольные суммы ────────────────────────────────────────────────────

function writeChecksums() {
  const lines = [];
  for (const name of Object.values(ARTIFACTS)) {
    const file = path.join(DIST, name);
    if (fs.existsSync(file)) lines.push(`${sha256(file)}  ${name}`);
  }
  fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
  log('контрольные суммы SHA-256:');
  for (const line of lines) console.log('  ' + line);
}

async function main() {
  const target = process.argv[2] || 'all';
  if (!['all', 'win', 'linux', 'checksums'].includes(target)) {
    console.error('Использование: node build/build.js [all|win|linux|checksums]');
    process.exit(2);
  }
  if (target === 'checksums') {
    writeChecksums();
    return;
  }
  if (target !== 'win' && process.platform !== 'linux') throw new Error('Поставки для Linux собираются только на Linux x86-64');
  fs.mkdirSync(DIST, { recursive: true });
  fs.mkdirSync(CACHE, { recursive: true });
  const app = stageApp();
  normalizeTree(app);
  if (target === 'all' || target === 'win') await buildWin(app);
  if (target === 'all' || target === 'linux') await buildLinux(app);
  writeChecksums();
  log(`готово: ${DIST}`);
}

main().catch((e) => {
  console.error('[сборка] ошибка: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
