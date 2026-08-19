# INSTALL
 cd to Project Directory
 ```
 cd A2Deb
 ```
Copy to Bin and Grant Access

 ```
sudo cp a2deb.js /usr/local/bin/a2deb && sudo chmod +x /usr/local/bin/a2deb
```

# COMMANDS
```
a2deb v1.0.0 - AppImage -> installable .deb, safely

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
  a2deb build ./MyApp.AppImage -n myapp -p 1.2.0 -m "AKAGI <dev@imakagi.io>"
  a2deb info ./MyApp.AppImage
```

# KINDLY GIVE US FEEDBACKS REGARDING ANY ISSUES
```
Email: imakagi@proton.me
```