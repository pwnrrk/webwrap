'use strict';

// Freedesktop icon theme lookup, shared by the webwrap CLI and the generated Electron apps.
// https://specifications.freedesktop.org/icon-theme-spec/latest/

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXTENSIONS = ['.svg', '.png', '.svgz'];

const home = () => os.homedir();
const configHome = () => process.env.XDG_CONFIG_HOME || path.join(home(), '.config');
const dataHome = () => process.env.XDG_DATA_HOME || path.join(home(), '.local/share');

function baseDirs() {
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
  return [path.join(home(), '.icons'), ...[dataHome(), ...dataDirs].map((d) => path.join(d, 'icons'))];
}

function readIni(file) {
  const sections = {};
  let current = null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return sections;
  }
  for (const line of text.split('\n')) {
    const header = /^\[(.+)\]\s*$/.exec(line);
    if (header) {
      current = sections[header[1]] = {};
      continue;
    }
    const eq = line.indexOf('=');
    if (current && eq > 0 && !line.startsWith('#')) {
      current[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return sections;
}

function commandOutput(bin, args) {
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().replace(/^'(.*)'$/, '$1');
  } catch {
    return '';
  }
}

/** Name of the icon theme selected in the running desktop environment. */
function currentTheme() {
  if (process.env.WEBWRAP_ICON_THEME) return process.env.WEBWRAP_ICON_THEME;

  const desktop = (process.env.XDG_CURRENT_DESKTOP || '').toLowerCase();
  const gsettings = (schema) => commandOutput('gsettings', ['get', schema, 'icon-theme']);
  const gtkIni = () =>
    readIni(path.join(configHome(), 'gtk-3.0/settings.ini')).Settings?.['gtk-icon-theme-name'];

  if (desktop.includes('kde')) {
    // A theme that came with a Global Theme is only recorded under kdedefaults/.
    const theme = ['kdeglobals', 'kdedefaults/kdeglobals']
      .map((f) => readIni(path.join(configHome(), f)).Icons?.Theme)
      .find(Boolean);
    return theme || 'breeze';
  }
  if (desktop.includes('lxqt')) {
    const theme = readIni(path.join(configHome(), 'lxqt/lxqt.conf')).General?.icon_theme;
    if (theme) return theme;
  }
  if (desktop.includes('xfce')) {
    const theme = commandOutput('xfconf-query', ['-c', 'xsettings', '-p', '/Net/IconThemeName']);
    if (theme) return theme;
  }
  if (desktop.includes('cinnamon')) return gsettings('org.cinnamon.desktop.interface') || gtkIni() || 'hicolor';
  if (desktop.includes('mate')) return gsettings('org.mate.interface') || gtkIni() || 'hicolor';
  if (desktop.includes('gnome')) {
    return gsettings('org.gnome.desktop.interface') || gtkIni() || 'hicolor';
  }
  // Bare window managers: settings.ini is what users usually edit.
  return gtkIni() || gsettings('org.gnome.desktop.interface') || 'hicolor';
}

/** Files that change when the user picks another icon theme. */
function themeConfigFiles() {
  return [
    'kdeglobals',
    'kdedefaults/kdeglobals',
    'gtk-3.0/settings.ini',
    'dconf/user',
    'lxqt/lxqt.conf',
    'xfce4/xfconf/xfce-perchannel-xml/xsettings.xml',
  ].map((f) => path.join(configHome(), f));
}

function loadTheme(name, bases) {
  for (const base of bases) {
    const ini = readIni(path.join(base, name, 'index.theme'));
    const info = ini['Icon Theme'];
    if (!info) continue;
    const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
    return {
      name,
      inherits: list(info.Inherits),
      dirs: [...list(info.Directories), ...list(info.ScaledDirectories)].map((dir) => {
        const d = ini[dir] || {};
        const size = Number(d.Size) || 48;
        const scalable = d.Type === 'Scalable';
        return {
          dir,
          min: scalable ? Number(d.MinSize) || size : size,
          max: scalable ? Number(d.MaxSize) || size : size,
          scale: Number(d.Scale) || 1,
        };
      }),
    };
  }
  return null;
}

/** The theme followed by its parents, ending with hicolor. */
function themeChain(start, bases) {
  const chain = [];
  const seen = new Set(['hicolor']);
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const theme = loadTheme(name, bases);
    if (!theme) return;
    chain.push(theme);
    theme.inherits.forEach(visit);
  };
  visit(start);
  const hicolor = loadTheme('hicolor', bases);
  if (hicolor) chain.push(hicolor);
  return chain;
}

// 0 when the directory covers the size; downscaling is preferred over upscaling.
function distance(d, size) {
  const min = d.min * d.scale;
  const max = d.max * d.scale;
  if (size < min) return min - size;
  if (size > max) return (size - max) * 1000;
  return 0;
}

/**
 * Finds the first of `names` provided by the theme or its parents.
 *
 * @returns {{ name: string, file: string } | null}
 */
function findIcon(names, size, theme = currentTheme()) {
  if (names.length === 0) return null;
  const bases = baseDirs();
  for (const { name: themeName, dirs } of themeChain(theme, bases)) {
    const ordered = [...dirs].sort((a, b) => distance(a, size) - distance(b, size));
    for (const name of names) {
      for (const { dir } of ordered) {
        for (const base of bases) {
          for (const ext of EXTENSIONS) {
            const file = path.join(base, themeName, dir, name + ext);
            if (fs.existsSync(file)) return { name, file };
          }
        }
      }
    }
  }
  return null;
}

/** Candidate names for the tray icon, most specific first. */
function trayNames(names) {
  return [...['-tray', '-panel', '-indicator'].flatMap((s) => names.map((n) => n + s)), ...names];
}

/** Candidate names for the tray icon while there are unread messages. */
function unreadTrayNames(names) {
  const suffixes = ['-tray-unread', '-indicator-unread', '-attention-panel', '-tray-attention', '-notification', '-msg'];
  return suffixes.flatMap((s) => names.map((n) => n + s));
}

module.exports = { currentTheme, findIcon, themeConfigFiles, trayNames, unreadTrayNames };
