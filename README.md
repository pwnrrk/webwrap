# webwrap

Build Electron desktop wrappers for web apps on Arch Linux. Uses the system `electron` package, so each app is a few KB.

```sh
sudo pacman -S electron nodejs npm
npm install && npm run build && npm link

webwrap doctor
webwrap add teams
webwrap add outlook
webwrap add messenger
webwrap add --url https://example.com --name "Example" --allow login.example.org
webwrap ls
webwrap rm teams --purge
webwrap pkgbuild teams        # PKGBUILD for a system-wide pacman install
```

Installs to `~/.local/share/webwrap`, `~/.local/bin/webwrap-<id>`, and a `.desktop` entry + icon.

Features: persistent per-app session, single instance, tray with unread badge (parsed from page title), hide-to-tray, window state, external links open in the default browser, mic/camera/notification permissions, Wayland + PipeWire screen sharing, Electron token stripped from UA.

If a login flow opens your browser instead of the app window, add the IdP host with `--allow <host>` then `webwrap rebuild <id>`.
