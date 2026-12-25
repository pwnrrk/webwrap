#!/usr/bin/env node
import { execFile } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { promisify } from 'node:util';
import { AppConfig, iconReport, installApp, listApps, loadConfig, paths, removeApp, writePkgbuild } from './build.js';
import { PRESETS } from './presets.js';

const execFileAsync = promisify(execFile);

const HELP = `webwrap - build Electron wrappers for web apps (Arch Linux)

Usage:
  webwrap add <preset> [options]     Install a preset (see: webwrap presets)
  webwrap add --url <url> --name <n> Install a custom site
  webwrap rebuild <id>               Refresh an app with the latest template
  webwrap ls                         List installed apps
  webwrap rm <id> [--purge]          Remove app (--purge also wipes its login session)
  webwrap pkgbuild <id> [--out dir]  Generate a PKGBUILD for pacman install
  webwrap presets                    List built-in presets
  webwrap doctor                     Check Electron, session type, tray support, icons

Options for add:
  --id <id>            App id (default: preset name / slug of --name)
  --name <name>        Display name
  --url <url>          Start URL
  --icon <file.png>    Icon (default: icon theme, else site favicon)
  --icon-name <name>   Icon theme name to use (repeatable)
  --allow <host>       Extra host allowed inside the window (repeatable)
  --ua <string>        Override user agent
  --electron <bin>     Electron executable (default: electron)
  --no-tray            Quit on window close instead of hiding to tray
  --start-hidden       Start minimized to tray
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: 'string' },
    name: { type: 'string' },
    url: { type: 'string' },
    icon: { type: 'string' },
    'icon-name': { type: 'string', multiple: true },
    allow: { type: 'string', multiple: true },
    ua: { type: 'string' },
    electron: { type: 'string' },
    out: { type: 'string' },
    'no-tray': { type: 'boolean' },
    'start-hidden': { type: 'boolean' },
    purge: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

// An explicit --icon file wins over the theme.
const iconNames = (fallback: string[]): string[] => values['icon-name'] ?? (values.icon ? [] : fallback);

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

async function cmdAdd(key: string | undefined): Promise<void> {
  const preset = key ? PRESETS[key] : undefined;
  if (key && !preset) throw new Error(`Unknown preset "${key}". Run: webwrap presets`);

  const url = values.url ?? preset?.url;
  if (!url) throw new Error('Give a preset or --url');
  const host = new URL(url).hostname;
  const name = values.name ?? preset?.name ?? host;
  const id = slugify(values.id ?? key ?? name);
  if (!id) throw new Error('Could not derive an app id; pass --id');

  const config: AppConfig = {
    id,
    name,
    url,
    iconNames: iconNames(preset?.icons ?? [id]),
    allowedHosts: [...new Set([host, ...(preset?.hosts ?? []), ...(values.allow ?? [])])],
    userAgent: values.ua,
    tray: !values['no-tray'],
    startHidden: Boolean(values['start-hidden']),
    category: preset?.category ?? 'Network;',
    electron: values.electron ?? 'electron',
    width: 1200,
    height: 800,
  };

  const warnings = await installApp(config, values.icon);
  warnings.forEach((w) => console.warn(`warn: ${w}`));
  console.log(`Installed ${name} -> run \`webwrap-${id}\` or find it in your app launcher`);
  if (!(process.env.PATH ?? '').split(':').includes(paths.bin)) {
    console.warn(`warn: ${paths.bin} is not in PATH`);
  }
}

async function cmdRebuild(id: string): Promise<void> {
  const config = await loadConfig(id);
  // Apps installed before icon theming have no names stored yet.
  const preset = Object.values(PRESETS).find((p) => p.url === config.url);
  config.iconNames = iconNames(config.iconNames ?? preset?.icons ?? [config.id]);
  const warnings = await installApp(config, values.icon);
  warnings.forEach((w) => console.warn(`warn: ${w}`));
  console.log(`Rebuilt ${config.name}`);
}

async function cmdList(): Promise<void> {
  const apps = await listApps();
  if (apps.length === 0) return console.log('No apps installed');
  const width = Math.max(...apps.map((a) => a.id.length));
  for (const a of apps) console.log(`${a.id.padEnd(width)}  ${a.name}  ${a.url}`);
}

function cmdPresets(): void {
  const width = Math.max(...Object.keys(PRESETS).map((k) => k.length));
  for (const [key, p] of Object.entries(PRESETS)) console.log(`${key.padEnd(width)}  ${p.name}  ${p.url}`);
}

async function cmdPkgbuild(id: string): Promise<void> {
  const dir = await writePkgbuild(id, path.resolve(values.out ?? '.'));
  console.log(`Wrote ${dir}/PKGBUILD -> cd there and run: makepkg -si`);
}

async function cmdDoctor(): Promise<void> {
  const electron = values.electron ?? 'electron';
  try {
    const { stdout } = await execFileAsync('pacman', ['-Q', electron]);
    console.log(`ok    ${stdout.trim()}`);
  } catch {
    console.log(`FAIL  ${electron} not installed -> sudo pacman -S ${electron}`);
  }
  try {
    await execFileAsync('rsvg-convert', ['--version']);
    console.log('ok    rsvg-convert');
  } catch {
    console.log('FAIL  rsvg-convert not installed, SVG theme icons will not load -> sudo pacman -S librsvg');
  }
  for (const line of await iconReport()) console.log(`info  ${line}`);
  console.log(`info  session: ${process.env.XDG_SESSION_TYPE ?? 'unknown'} (${process.env.XDG_CURRENT_DESKTOP ?? 'unknown DE'})`);
  if (/gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')) {
    console.log('info  GNOME needs the AppIndicator extension for tray icons (pacman -S gnome-shell-extension-appindicator)');
  }
  if (process.env.XDG_SESSION_TYPE === 'wayland') {
    console.log('info  screen sharing on Wayland needs xdg-desktop-portal + pipewire running');
  }
}

async function main(): Promise<void> {
  const [cmd, arg] = positionals;
  if (values.help || !cmd) return console.log(HELP);

  const needId = (): string => {
    if (!arg) throw new Error(`Usage: webwrap ${cmd} <id>`);
    return arg;
  };

  switch (cmd) {
    case 'add':
      return cmdAdd(arg);
    case 'rebuild':
      return cmdRebuild(needId());
    case 'ls':
    case 'list':
      return cmdList();
    case 'rm':
    case 'remove':
      await removeApp(needId(), Boolean(values.purge));
      return console.log(`Removed ${arg}`);
    case 'pkgbuild':
      return cmdPkgbuild(needId());
    case 'presets':
      return cmdPresets();
    case 'doctor':
      return cmdDoctor();
    default:
      throw new Error(`Unknown command "${cmd}"\n\n${HELP}`);
  }
}

main().catch((err: unknown) => {
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
