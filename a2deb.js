#!/usr/bin/env node

//dev<imakagi@proton.me>
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const VERSION = '1.0.0';

function die(msg, code = 1) {
  console.error(`[a2deb] error: ${msg}`);
  process.exit(code);
}

function log(msg) {
  console.log(`[a2deb] ${msg}`);
}

function which(bin) {
  const r = spawnSync('which', [bin]);
  return r.status === 0;
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'pipe', ...opts });
  if (r.status !== 0) {
    const out = (r.stderr || r.stdout || Buffer.from('')).toString();
    throw new Error(`${cmd} ${args.join(' ')} failed:\n${out}`);
  }
  return (r.stdout || Buffer.from('')).toString();
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ---- arg parsing (no deps) ----
function parseArgs(argv) {
  const args = { _: [] };
  const aliases = {
    n: 'name', a: 'arch', m: 'maintainer', d: 'description',
    o: 'output', i: 'icon', c: 'category', p: 'pkg-version', k: 'keep',
    h: 'help',
  };
  for (let idx = 0; idx < argv.length; idx++) {
    let tok = argv[idx];
    if (tok.startsWith('--')) {
      let [key, val] = tok.slice(2).split('=');
      if (val === undefined) {
        if (['keep', 'help', 'no-desktop', 'yes'].includes(key)) {
          val = true;
        } else {
          val = argv[++idx];
        }
      }
      args[key] = val;
    } else if (tok.startsWith('-') && tok.length > 1) {
      const key = aliases[tok.slice(1)] || tok.slice(1);
      let val = argv[++idx];
      if (key === 'keep' || key === 'help') { val = true; idx--; }
      args[key] = val;
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function usage() {
  console.log(`a2deb v${VERSION} - AppImage -> installable .deb, safely

USAGE:
  a2deb build <file.AppImage> [options]
  a2deb info  <file.AppImage>

OPTIONS:
  -n, --name <name>          Package/binary name (default: derived from AppImage)
  -p, --pkg-version <ver>    Package version (default: 1.0.0, or parsed from filename)
  -a, --arch <arch>          amd64 | arm64 | i386 (default: amd64)
  -m, --maintainer <str>     "Name <email>" (default: "unknown <unknown@localhost>")
  -d, --description <str>    Short description (default: parsed from .desktop, or name)
  -c, --category <cat>       Desktop category (default: parsed from .desktop, or Utility)
  -i, --icon <path>          Override icon (png/svg) instead of the one bundled in the AppImage
  -o, --output <dir>         Output directory for the .deb (default: cwd)
  -k, --keep                 Keep the staging directory for inspection
      --no-sandbox           Bake --no-sandbox into the launcher (fixes Electron
                              "SUID sandbox helper" crash on run as regular user)
      --args <str>           Extra fixed args to always pass to the AppImage
  -h, --help                 Show this help

EXAMPLES:
  a2deb build ./MyApp-1.2.0-x86_64.AppImage
  a2deb build ./MyApp.AppImage -n myapp -p 1.2.0 -m "DUROV <dev@balenci.io>"
  a2deb info ./MyApp.AppImage
`);
}

// desktop file parsing 
function parseDesktopFile(content) {
  const out = {};
  let inEntry = false;
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('[')) {
      inEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inEntry || !line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (!(key in out)) out[key] = val; // first occurrence takes it
  }
  return out;
}

function findFirst(dir, predicate, maxDepth = 3) {
  const stack = [{ p: dir, depth: 0 }];
  while (stack.length) {
    const { p, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isDirectory() && depth < maxDepth) stack.push({ p: full, depth: depth + 1 });
      else if (e.isFile() && predicate(e.name, full)) return full;
    }
  }
  return null;
}

function sanitizePkgName(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9+.-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-') || 'app';
}

function guessNameVersionFromFilename(file) {
  let base = path.basename(file).replace(/\.AppImage$/i, '');
  // strip a trailing arch tag first so it never gets mistaken for a version
  base = base.replace(/[-_](x86_64|amd64|arm64|aarch64|i386|i686)$/i, '');
  // common pattern: Name-1.2.3  |  Name_1.2.3  |  Name-v1.2.3
  const m = base.match(/^(.*?)[-_ ]v?(\d+\.\d+(?:\.\d+)*|\d{3,})$/i);
  if (m) return { name: m[1], version: m[2] };
  return { name: base, version: null };
}

function extractAppImage(appImagePath, workDir) {
  const absImage = path.resolve(appImagePath);
  fs.chmodSync(absImage, 0o755);
  log('extracting AppImage (--appimage-extract)...');
  const r = spawnSync(absImage, ['--appimage-extract'], { cwd: workDir, stdio: 'pipe' });
  if (r.status !== 0) {
    const out = (r.stderr || r.stdout || Buffer.from('')).toString();
    throw new Error(`AppImage extraction failed (is it a valid, executable AppImage?):\n${out}`);
  }
  const squashRoot = path.join(workDir, 'squashfs-root');
  if (!fs.existsSync(squashRoot)) die('extraction succeeded but squashfs-root not found');
  return squashRoot;
}

function findIcon(squashRoot, iconHint) {
  // 1. root-level file matching Icon= name, any of these extensions
  const exts = ['.png', '.svg', '.xpm'];
  if (iconHint) {
    const direct = findFirst(squashRoot, (n) => path.parse(n).name === iconHint && exts.includes(path.extname(n).toLowerCase()));
    if (direct) return direct;
  }
  // 2. .DirIcon
  const dirIcon = path.join(squashRoot, '.DirIcon');
  if (fs.existsSync(dirIcon)) return dirIcon;
  // 3. any top-level png/svg
  const any = findFirst(squashRoot, (n) => exts.includes(path.extname(n).toLowerCase()));
  return any;
}

function detectArchForIconConvert() {
  return which('convert') || which('magick');
}

function buildIconSet(iconSrc, iconsRoot, pkgName) {
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
  const ext = path.extname(iconSrc).toLowerCase();

  if (ext === '.svg') {
    const dir = path.join(iconsRoot, 'scalable', 'apps');
    mkdirp(dir);
    fs.copyFileSync(iconSrc, path.join(dir, `${pkgName}.svg`));
    return;
  }

  const canConvert = detectArchForIconConvert();
  if (!canConvert) {
    // no imagemagick: just drop the icon into 256x256 (best-effort) and hicolor scalable fallback
    const dir = path.join(iconsRoot, '256x256', 'apps');
    mkdirp(dir);
    fs.copyFileSync(iconSrc, path.join(dir, `${pkgName}.png`));
    log('note: ImageMagick not found — installed single icon size only (256x256). Install `imagemagick` for a full icon set.');
    return;
  }

  const bin = which('convert') ? 'convert' : 'magick';
  for (const size of sizes) {
    const dir = path.join(iconsRoot, `${size}x${size}`, 'apps');
    mkdirp(dir);
    const dest = path.join(dir, `${pkgName}.png`);
    try {
      execFileSync(bin, [iconSrc, '-resize', `${size}x${size}`, dest], { stdio: 'pipe' });
    } catch (e) {
      // best effort per-size
    }
  }
}

function buildControlFile(opts) {
  const {
    pkgName, pkgVersion, arch, maintainer, description, depends,
  } = opts;
  const lines = [
    `Package: ${pkgName}`,
    `Version: ${pkgVersion}`,
    `Architecture: ${arch}`,
    `Maintainer: ${maintainer}`,
    `Section: utils`,
    `Priority: optional`,
  ];
  if (depends) lines.push(`Depends: ${depends}`);
  lines.push(`Description: ${description}`);
  lines.push(''); // trailing newline required
  return lines.join('\n');
}

function cmdInfo(args) {
  const appImagePath = args._[1];
  if (!appImagePath) die('usage: a2deb info <file.AppImage>');
  if (!fs.existsSync(appImagePath)) die(`file not found: ${appImagePath}`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2deb-'));
  try {
    const squashRoot = extractAppImage(appImagePath, workDir);
    const desktopPath = findFirst(squashRoot, (n) => n.endsWith('.desktop'), 1);
    const guess = guessNameVersionFromFilename(appImagePath);
    console.log(`file:        ${appImagePath}`);
    console.log(`guessed name: ${guess.name}`);
    console.log(`guessed ver:  ${guess.version || '(none found in filename)'}`);
    if (desktopPath) {
      const entry = parseDesktopFile(fs.readFileSync(desktopPath, 'utf8'));
      console.log(`desktop file: ${path.relative(squashRoot, desktopPath)}`);
      console.log(`  Name:     ${entry.Name || '(none)'}`);
      console.log(`  Exec:     ${entry.Exec || '(none)'}`);
      console.log(`  Icon:     ${entry.Icon || '(none)'}`);
      console.log(`  Comment:  ${entry.Comment || '(none)'}`);
      console.log(`  Category: ${entry.Categories || '(none)'}`);
    } else {
      console.log('desktop file: (none found)');
    }
    const icon = findIcon(squashRoot, desktopPath ? parseDesktopFile(fs.readFileSync(desktopPath, 'utf8')).Icon : null);
    console.log(`icon file:    ${icon ? path.relative(squashRoot, icon) : '(none found)'}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function cmdBuild(args) {
  const appImagePath = args._[1];
  if (!appImagePath) die('usage: a2deb build <file.AppImage> [options]  (--help for options)');
  if (!fs.existsSync(appImagePath)) die(`file not found: ${appImagePath}`);
  if (!which('dpkg-deb')) die('dpkg-deb not found. Install it: sudo apt install dpkg-dev');

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2deb-'));
  const outDir = path.resolve(args.output || process.cwd());
  mkdirp(outDir);

  try {
    const squashRoot = extractAppImage(appImagePath, workDir);

    const desktopPath = findFirst(squashRoot, (n) => n.endsWith('.desktop'), 1);
    const desktopEntry = desktopPath ? parseDesktopFile(fs.readFileSync(desktopPath, 'utf8')) : {};

    const guess = guessNameVersionFromFilename(appImagePath);
    const rawName = args.name || desktopEntry.Name || guess.name || 'myapp';
    const pkgName = sanitizePkgName(rawName);
    const pkgVersion = args['pkg-version'] || guess.version || '1.0.0';
    const arch = args.arch || 'amd64';
    const maintainer = args.maintainer || 'unknown <unknown@localhost>';
    const description = args.description || desktopEntry.Comment || `${rawName} (packaged from AppImage by a2deb)`;
    const category = (args.category || desktopEntry.Categories || 'Utility;').replace(/;+$/, '') + ';';

    log(`package: ${pkgName}  version: ${pkgVersion}  arch: ${arch}`);

    const pkgRoot = path.join(workDir, 'pkgroot');
    const optDir = path.join(pkgRoot, 'opt', pkgName);
    const binDir = path.join(pkgRoot, 'usr', 'bin');
    const appsDir = path.join(pkgRoot, 'usr', 'share', 'applications');
    const iconsRoot = path.join(pkgRoot, 'usr', 'share', 'icons', 'hicolor');
    const debianDir = path.join(pkgRoot, 'DEBIAN');
    mkdirp(optDir); mkdirp(binDir); mkdirp(appsDir); mkdirp(iconsRoot); mkdirp(debianDir);

    // ship the AppImage itself inside /opt/<pkgName>/ and symlink a launcher into /usr/bin
    const absImage = path.resolve(appImagePath);
    const shippedImageName = `${pkgName}.AppImage`;
    fs.copyFileSync(absImage, path.join(optDir, shippedImageName));
    fs.chmodSync(path.join(optDir, shippedImageName), 0o755);

    const fixedArgs = [
      args['no-sandbox'] ? '--no-sandbox' : null,
      args.args || null,
    ].filter(Boolean).join(' ');
    const fixedArgsStr = fixedArgs ? `${fixedArgs} ` : '';

    const launcherPath = path.join(binDir, pkgName);
    fs.writeFileSync(launcherPath, `#!/bin/sh\nexec "/opt/${pkgName}/${shippedImageName}" ${fixedArgsStr}"$@"\n`);
    fs.chmodSync(launcherPath, 0o755);

    // icon
    let iconSrc = args.icon ? path.resolve(args.icon) : findIcon(squashRoot, desktopEntry.Icon);
    if (iconSrc && fs.existsSync(iconSrc)) {
      buildIconSet(iconSrc, iconsRoot, pkgName);
    } else {
      log('warning: no icon found — package will use the generic system icon');
    }

    // .desktop file
    if (args['no-desktop'] !== true) {
      const desktopOut = [
        '[Desktop Entry]',
        `Name=${desktopEntry.Name || rawName}`,
        `Comment=${description}`,
        `Exec=${pkgName} ${fixedArgsStr}%U`,
        `Icon=${pkgName}`,
        'Terminal=false',
        'Type=Application',
        `Categories=${category}`,
      ].join('\n') + '\n';
      fs.writeFileSync(path.join(appsDir, `${pkgName}.desktop`), desktopOut);
    }

    // control file
    const control = buildControlFile({ pkgName, pkgVersion, arch, maintainer, description, depends: args.depends });
    fs.writeFileSync(path.join(debianDir, 'control'), control);

    // postinst: refresh desktop db + icon cache, best-effort
    const postinst = `#!/bin/sh\nset -e\nif command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi\nif command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q /usr/share/icons/hicolor || true; fi\nexit 0\n`;
    fs.writeFileSync(path.join(debianDir, 'postinst'), postinst);
    fs.chmodSync(path.join(debianDir, 'postinst'), 0o755);
    fs.writeFileSync(path.join(debianDir, 'postrm'), postinst);
    fs.chmodSync(path.join(debianDir, 'postrm'), 0o755);

    // permissions sanity
    sh('find', [pkgRoot, '-type', 'd', '-exec', 'chmod', '755', '{}', ';']);

    const debName = `${pkgName}_${pkgVersion}_${arch}.deb`;
    const debOutPath = path.join(outDir, debName);
    log('building .deb with dpkg-deb...');
    sh('dpkg-deb', ['--root-owner-group', '--build', pkgRoot, debOutPath]);

    log(`done -> ${debOutPath}`);
    console.log(debOutPath);
  } finally {
    if (args.keep) {
      log(`staging kept at: ${workDir}`);
    } else {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}

function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0];

  if (args.help || !cmd || cmd === 'help') return usage();
  if (cmd === 'build') return cmdBuild(args);
  if (cmd === 'info') return cmdInfo(args);
  die(`unknown command "${cmd}" (use build|info|help)`);
}

try {
  main();
} catch (e) {
  die(e.message);
}
