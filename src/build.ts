import axios from 'axios';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Icon theme lookup, shared with the generated apps. */
const { currentTheme, findIcon } = createRequire(import.meta.url)('../template/icons.cjs') as {
  currentTheme(): string;
  findIcon(names: string[], size: number): { name: string; file: string } | null;
};

/** Persisted per-app configuration; also read at runtime by the Electron main process. */
export interface AppConfig {
  id: string;
  name: string;
  url: string;
  /** Icon theme names to look for, most preferred first. Empty disables theming. */
  iconNames?: string[];
  allowedHosts: string[];
  /** Overrides the user agent. By default the Electron token is stripped from Chromium's own. */
  userAgent?: string;
  /** Keep a tray icon and hide to tray on window close. */
  tray: boolean;
  startHidden: boolean;
  category: string;
  /** Electron executable used by the launcher, e.g. `electron` or `electron33`. */
  electron: string;
  width: number;
  height: number;
}

const HOME = os.homedir();
const DATA_HOME = process.env.XDG_DATA_HOME ?? path.join(HOME, '.local/share');

/** Filesystem locations webwrap installs into. All are user-level, no root needed. */
export const paths = {
  apps: path.join(DATA_HOME, 'webwrap/apps'),
  desktop: path.join(DATA_HOME, 'applications'),
  icons: path.join(DATA_HOME, 'icons/hicolor/256x256/apps'),
  bin: path.join(HOME, '.local/bin'),
  config: process.env.XDG_CONFIG_HOME ?? path.join(HOME, '.config'),
};

const TEMPLATE_DIR = fileURLToPath(new URL('../template/', import.meta.url));

const appDir = (id: string): string => path.join(paths.apps, id);
const launcherPath = (id: string): string => path.join(paths.bin, `webwrap-${id}`);
const desktopPath = (id: string): string => path.join(paths.desktop, `webwrap-${id}.desktop`);
const iconPath = (id: string): string => path.join(paths.icons, `webwrap-${id}.png`);

const exists = (p: string): Promise<boolean> =>
  fs.access(p).then(
    () => true,
    () => false,
  );

/**
 * Generates the Electron app, launcher script, icon and .desktop entry for an app.
 * Re-running it for an existing id refreshes the code but keeps the stored login session.
 *
 * @param config - Full app configuration to install.
 * @param iconSource - Local image path to use as the icon; when omitted an existing icon is kept, else the site favicon is fetched.
 * @returns Warnings that did not stop the install (e.g. icon fetch failure).
 */
export async function installApp(config: AppConfig, iconSource?: string): Promise<string[]> {
  const warnings: string[] = [];
  const dir = appDir(config.id);
  await fs.mkdir(dir, { recursive: true });

  await Promise.all(
    ['main.cjs', 'icons.cjs'].map((f) => fs.copyFile(path.join(TEMPLATE_DIR, f), path.join(dir, f))),
  );
  await fs.writeFile(path.join(dir, 'package.json'), packageJson(config));
  await fs.writeFile(path.join(dir, 'app.json'), JSON.stringify(config, null, 2));

  const hasIcon = await resolveIcon(config, iconSource, path.join(dir, 'icon.png'), warnings);

  await fs.mkdir(paths.bin, { recursive: true });
  await fs.writeFile(
    launcherPath(config.id),
    `#!/bin/sh\nexec "${config.electron}" "${dir}" "$@"\n`,
    { mode: 0o755 },
  );

  await fs.mkdir(paths.desktop, { recursive: true });
  if (hasIcon) {
    await fs.mkdir(paths.icons, { recursive: true });
    await fs.copyFile(path.join(dir, 'icon.png'), iconPath(config.id));
  }
  await fs.writeFile(
    desktopPath(config.id),
    desktopEntry(config, launcherPath(config.id), desktopIcon(config, hasIcon ? `webwrap-${config.id}` : undefined)),
  );

  await Promise.allSettled([
    execFileAsync('update-desktop-database', [paths.desktop]),
    // Makes the Plasma menu re-read the entry right away.
    execFileAsync('kbuildsycoca6'),
    execFileAsync('gtk-update-icon-cache', ['-q', '-t', path.join(DATA_HOME, 'icons/hicolor')]),
  ]);
  return warnings;
}

/**
 * Removes an installed app and its desktop integration.
 *
 * @param id - App id as shown by `webwrap ls`.
 * @param purge - Also delete the persisted browser session (logins, cache) in the user config dir.
 * @throws If no app with that id is installed.
 */
export async function removeApp(id: string, purge: boolean): Promise<void> {
  if (!(await exists(appDir(id)))) throw new Error(`No installed app "${id}"`);
  const targets = [appDir(id), launcherPath(id), desktopPath(id), iconPath(id)];
  if (purge) targets.push(path.join(paths.config, `webwrap-${id}`));
  await Promise.all(targets.map((t) => fs.rm(t, { recursive: true, force: true })));
}

/**
 * Loads the stored config for one installed app.
 *
 * @throws If no app with that id is installed.
 */
export async function loadConfig(id: string): Promise<AppConfig> {
  try {
    return JSON.parse(await fs.readFile(path.join(appDir(id), 'app.json'), 'utf8')) as AppConfig;
  } catch {
    throw new Error(`No installed app "${id}"`);
  }
}

/** Loads configs of every installed app, sorted by id. */
export async function listApps(): Promise<AppConfig[]> {
  const ids = await fs.readdir(paths.apps).catch(() => [] as string[]);
  const configs = await Promise.all(ids.map((id) => loadConfig(id).catch(() => null)));
  return configs.filter((c): c is AppConfig => c !== null).sort((a, b) => a.id.localeCompare(b.id));
}

/** Which icon each installed app's menu entry uses, and what the current theme offers for it. */
export async function iconReport(): Promise<string[]> {
  const lines = [`icon theme: ${currentTheme()}`];
  for (const app of await listApps()) {
    const entry = await fs.readFile(desktopPath(app.id), 'utf8').catch(() => '');
    const used = /^Icon=(.*)$/m.exec(entry)?.[1] ?? 'no menu entry';
    const found = findIcon(app.iconNames ?? [], 256)?.file ?? (app.iconNames ? 'none' : 'not set up, run rebuild');
    lines.push(`${app.id}: menu uses "${used}", theme file: ${found}`);
    if (await exists(`/usr/share/applications/webwrap-${app.id}.desktop`)) {
      lines.push(`${app.id}: also installed system-wide by pacman`);
    }
  }
  return lines;
}

/**
 * Writes an Arch PKGBUILD (plus the app files it packages) so the wrapper can be installed system-wide with pacman.
 *
 * @param id - Installed app id.
 * @param outRoot - Directory in which `webwrap-<id>/` is created.
 * @returns Path of the generated package directory.
 */
export async function writePkgbuild(id: string, outRoot: string): Promise<string> {
  const config = await loadConfig(id);
  const pkgname = `webwrap-${id}`;
  const out = path.join(outRoot, pkgname);
  const src = appDir(id);
  await fs.mkdir(out, { recursive: true });

  const files = ['main.cjs', 'icons.cjs', 'package.json', 'app.json'];
  const hasIcon = await exists(path.join(src, 'icon.png'));
  if (hasIcon) files.push('icon.png');
  await Promise.all(files.map((f) => fs.copyFile(path.join(src, f), path.join(out, f))));

  const launcher = `#!/bin/sh\nexec ${config.electron} /usr/lib/${pkgname} "$@"`;
  const desktop = desktopEntry(config, pkgname, desktopIcon(config, hasIcon ? pkgname : undefined)).trimEnd();

  const lines = [
    `pkgname=${pkgname}`,
    `pkgver=1.0.0`,
    `pkgrel=1`,
    `pkgdesc="${config.name} desktop wrapper (Electron)"`,
    `arch=('any')`,
    `url="${config.url}"`,
    `license=('MIT')`,
    `depends=('${config.electron}' 'librsvg')`,
    `source=(${files.join(' ')})`,
    `sha256sums=(${files.map(() => `'SKIP'`).join(' ')})`,
    ``,
    `package() {`,
    `  install -Dm644 main.cjs icons.cjs package.json app.json ${hasIcon ? 'icon.png ' : ''}-t "$pkgdir/usr/lib/${pkgname}/"`,
    `  install -Dm755 /dev/stdin "$pkgdir/usr/bin/${pkgname}" <<'EOF'`,
    launcher,
    `EOF`,
    `  install -Dm644 /dev/stdin "$pkgdir/usr/share/applications/${pkgname}.desktop" <<'EOF'`,
    desktop,
    `EOF`,
    ...(hasIcon
      ? [`  install -Dm644 icon.png "$pkgdir/usr/share/icons/hicolor/256x256/apps/${pkgname}.png"`]
      : []),
    `}`,
    ``,
  ];
  await fs.writeFile(path.join(out, 'PKGBUILD'), lines.join('\n'));
  return out;
}

function packageJson(config: AppConfig): string {
  return JSON.stringify(
    {
      name: `webwrap-${config.id}`,
      version: '1.0.0',
      main: 'main.cjs',
      desktopName: `webwrap-${config.id}.desktop`,
    },
    null,
    2,
  );
}

/** A themed icon name when the current theme has one, so the launcher matches the desktop. */
function desktopIcon(config: AppConfig, installed: string | undefined): string {
  return findIcon(config.iconNames ?? [], 256)?.name ?? installed ?? 'applications-internet';
}

function desktopEntry(config: AppConfig, exec: string, icon: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${config.name}`,
    `Comment=${config.name} (Electron wrapper)`,
    `Exec=${exec}`,
    `Icon=${icon}`,
    'Terminal=false',
    `Categories=${config.category}`,
    `StartupWMClass=webwrap-${config.id}`,
    'StartupNotify=true',
    '',
  ].join('\n');
}

async function resolveIcon(
  config: AppConfig,
  source: string | undefined,
  dest: string,
  warnings: string[],
): Promise<boolean> {
  if (source) {
    await fs.copyFile(path.resolve(source), dest);
    return true;
  }
  if (await exists(dest)) return true;
  try {
    const host = new URL(config.url).hostname;
    const { data } = await axios.get<ArrayBuffer>('https://www.google.com/s2/favicons', {
      params: { domain: host, sz: 256 },
      responseType: 'arraybuffer',
      timeout: 10_000,
    });
    await fs.writeFile(dest, Buffer.from(data));
    return true;
  } catch (err) {
    const reason = axios.isAxiosError(err) ? err.message : String(err);
    warnings.push(`Icon fetch failed (${reason}); pass --icon <file.png>`);
    return false;
  }
}
