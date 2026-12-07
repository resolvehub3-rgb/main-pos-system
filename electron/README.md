# SamTill POS — Windows Desktop Installer (`.exe`)

The desktop app wraps SamTill POS in an Electron shell with built-in USB/LAN
ESC/POS receipt printing and RJ11 cash drawer kick (`ESC p`) inside the main
process—so cashier computers **never** need Node.js or `npm run print-bridge`.

Meanwhile, Shop Owners and Super-Admins continue using the **SamTill PWA**
on mobile phones, tablets, or laptops to manage products and monitor live sales.

## Building `SamTill-POS-Setup.exe`

From the repository root:

```bash
npm run build
npm --prefix electron install
# Optional: set the hosted web POS URL in electron/config.json ("appUrl")
# so the desktop installer always loads your live production deployment.
npm --prefix electron run build:win
```

Output installer:

- `dist-electron/SamTill-POS-Setup.exe`

## Publishing the `.exe` for Registered Users

1. Upload `dist-electron/SamTill-POS-Setup.exe` to your private Supabase Storage
   bucket (`installers/windows/SamTill-POS-Setup.exe`), **or** host it on a
   release URL and set `INSTALLER_DOWNLOAD_URL` in your deployment environment.
2. Signed-in, registered users can then download it from **My Account** or
   **Download** via `POST /api/download`.
