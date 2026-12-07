/**
 * Native ESC/POS thermal printer and RJ11 cash-drawer hardware engine for
 * SamTill POS Desktop (Windows `.exe`).
 *
 * Runs directly inside Electron's Node main process so cashier computers
 * never need Node.js installed separately or a background `print-bridge`
 * terminal command.
 */
'use strict';

const { execFile } = require('node:child_process');
const { createConnection } = require('node:net');
const { unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const PRINTER_CACHE_MS = 60_000;
const printerCache = { printers: [], at: 0, error: undefined, inflight: null };

async function enumeratePrinters() {
  if (process.platform !== 'win32') return [];
  const script =
    'Get-CimInstance -ClassName Win32_Printer | ' +
    'Select-Object Name, PortName, Default | ' +
    'ConvertTo-Json -Compress';

  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true },
  );

  const parsed = JSON.parse(stdout.trim() || '[]');
  const rows = Array.isArray(parsed) ? parsed : [parsed];

  return rows
    .filter((row) => Boolean(row) && typeof row === 'object')
    .map((row) => {
      const name = String(row.Name ?? row.name ?? '');
      const port = String(row.PortName ?? row.portName ?? '');
      return {
        name,
        port,
        isDefault: Boolean(row.Default ?? row.default),
        isUsb: /^USB\d*$/i.test(port) || /^USB/i.test(port),
      };
    })
    .filter((p) => p.name.length > 0);
}

function refreshPrinters() {
  if (printerCache.inflight) return printerCache.inflight;
  const pending = enumeratePrinters()
    .then((printers) => {
      printerCache.printers = printers;
      printerCache.error = undefined;
      return printers;
    })
    .catch((err) => {
      printerCache.error = err instanceof Error ? err.message : String(err);
      return printerCache.printers;
    })
    .finally(() => {
      printerCache.at = Date.now();
      printerCache.inflight = null;
    });
  printerCache.inflight = pending;
  return pending;
}

async function listPrinters() {
  if (printerCache.at && Date.now() - printerCache.at < PRINTER_CACHE_MS) {
    return printerCache.printers;
  }
  return refreshPrinters();
}

async function resolvePrinterName(requested) {
  if (requested && typeof requested === 'string' && requested.trim()) {
    return requested.trim();
  }
  const printers = await listPrinters();
  const match =
    printers.find((p) => p.isUsb && p.isDefault) ||
    printers.find((p) => p.isUsb) ||
    printers.find((p) => p.isDefault);
  return match?.name;
}

const RAW_PRINTER_SCRIPT = `
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class SamtechRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
  }

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pDefault);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, ref DOCINFO di);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);
}
'@

function Assert-Win32([bool]$Ok, [string]$What) {
  if (-not $Ok) {
    $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "$What failed with Win32 error $code"
  }
}

$printerName = $env:SAMTECH_PRINTER
$dataPath    = $env:SAMTECH_DATA
$copies      = [int]$env:SAMTECH_COPIES
if ($copies -lt 1) { $copies = 1 }

$bytes = [System.IO.File]::ReadAllBytes($dataPath)

$handle = [IntPtr]::Zero
Assert-Win32 ([SamtechRawPrinter]::OpenPrinter($printerName, [ref]$handle, [IntPtr]::Zero)) "OpenPrinter"

try {
  for ($i = 0; $i -lt $copies; $i++) {
    $doc = New-Object SamtechRawPrinter+DOCINFO
    $doc.pDocName     = 'SamTill POS Receipt'
    $doc.pOutputFile  = $null
    $doc.pDatatype    = 'RAW'

    Assert-Win32 ([SamtechRawPrinter]::StartDocPrinter($handle, 1, [ref]$doc)) "StartDocPrinter"
    try {
      Assert-Win32 ([SamtechRawPrinter]::StartPagePrinter($handle)) "StartPagePrinter"

      $ptr = [Runtime.InteropServices]::AllocHGlobal($bytes.Length)
      try {
        [Runtime.InteropServices]::Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
        $written = 0
        Assert-Win32 ([SamtechRawPrinter]::WritePrinter($handle, $ptr, $bytes.Length, [ref]$written)) "WritePrinter"
        if ($written -ne $bytes.Length) {
          throw "Short write: $written of $($bytes.Length) bytes accepted by the printer"
        }
      }
      finally {
        [Runtime.InteropServices]::FreeHGlobal($ptr)
      }

      Assert-Win32 ([SamtechRawPrinter]::EndPagePrinter($handle)) "EndPagePrinter"
    }
    finally {
      [SamtechRawPrinter]::EndDocPrinter($handle) | Out-Null
    }
  }

  Write-Output (ConvertTo-Json @{ ok = $true; printer = $printerName; bytes = $bytes.Length; copies = $copies } -Compress)
}
finally {
  [SamtechRawPrinter]::ClosePrinter($handle) | Out-Null
}
`.trim();

function parseJsonLine(stdout) {
  for (const line of String(stdout).split(/\r?\n/).reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      return JSON.parse(trimmed);
    } catch {
      continue;
    }
  }
  return null;
}

async function printViaSpooler(data, printerName, copies) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const scriptPath = join(tmpdir(), `samtill-print-${stamp}.ps1`);
  const dataPath = join(tmpdir(), `samtill-job-${stamp}.bin`);

  await writeFile(scriptPath, RAW_PRINTER_SCRIPT, 'utf8');
  await writeFile(dataPath, data);

  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          SAMTECH_PRINTER: printerName,
          SAMTECH_DATA: dataPath,
          SAMTECH_COPIES: String(copies),
        },
      },
    );
    const result = parseJsonLine(stdout);
    if (!result?.ok) {
      throw new Error(stderr.trim() || stdout.trim() || 'The Windows printer rejected the job.');
    }
  } finally {
    await Promise.allSettled([unlink(scriptPath), unlink(dataPath)]);
  }
}

function printViaNetwork(data, host, port, copies) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const payload = Buffer.alloc(data.length * copies);
    for (let i = 0; i < copies; i++) {
      payload.set(data, i * data.length);
    }

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Timed out connecting to printer at ${host}:${port}`));
    }, 10_000);

    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    socket.once('connect', () => {
      socket.end(payload, () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
}

async function dispatchRawBytes({ data, printer, copies = 1, networkHost, networkPort = 9100 }) {
  const started = Date.now();
  const safeCopies = Math.max(1, Math.min(Number(copies) || 1, 10));

  if (networkHost) {
    await printViaNetwork(data, networkHost, networkPort, safeCopies);
    return {
      ok: true,
      transport: 'desktop-network',
      target: `${networkHost}:${networkPort}`,
      bytes: data.length,
      durationMs: Date.now() - started,
    };
  }

  const printerName = await resolvePrinterName(printer);
  if (!printerName) {
    throw new Error('No thermal printer found in Windows Printers & Scanners. Connect your USB receipt printer and install its Windows driver.');
  }

  await printViaSpooler(data, printerName, safeCopies);
  return {
    ok: true,
    transport: 'desktop-usb',
    target: printerName,
    bytes: data.length,
    durationMs: Date.now() - started,
  };
}

async function openCashDrawer(opts = {}) {
  const pinByte = opts.pin === 1 ? 0x01 : 0x00;
  const payload = Uint8Array.from([0x1b, 0x40, 0x1b, 0x70, pinByte, 0x19, 0xfa]);
  const res = await dispatchRawBytes({ ...opts, data: payload, copies: 1 });
  return { ...res, drawerOpened: true };
}

async function printTestPage(opts = {}) {
  const now = new Date().toISOString();
  const lines = [
    '\x1b@',
    '\x1b\x61\x01',
    '\x1b\x45\x01',
    'SAMTILL POS DESKTOP\x0a',
    '\x1b\x45\x00',
    'PRINTER TEST PAGE\x0a',
    '\x1b\x61\x00',
    '--------------------------------\x0a',
    'Mode:       Windows Desktop App\x0a',
    `Time:       ${now}\x0a`,
    '--------------------------------\x0a',
    'Thermal printing via SamTill\x0a',
    'Desktop is working correctly.\x0a',
    '\x1b\x64\x04',
    '\x1d\x56\x42\x03',
  ].join('');
  return dispatchRawBytes({ ...opts, data: Buffer.from(lines, 'binary'), copies: 1 });
}

module.exports = {
  listPrinters,
  refreshPrinters,
  resolvePrinterName,
  dispatchRawBytes,
  openCashDrawer,
  printTestPage,
};
