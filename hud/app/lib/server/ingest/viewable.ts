import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';

/**
 * A copy of a picture that the app can show.
 *
 * The app draws pictures the way a browser does, and a browser cannot draw
 * the HEIC photos an iPhone takes, nor TIFFs. The computer itself can, so it
 * is asked to make a JPEG copy, once, which is then what gets shown and what
 * Jarvis looks at. The original is kept as it was.
 */

/** The kinds of picture that have to be converted before they can be shown. */
export function needsCopy(name: string, mime: string, head: Buffer): boolean {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (['heic', 'heif', 'tif', 'tiff'].includes(ext) || /image\/(heic|heif|tiff)/.test(mime)) return true;
  const brand = head.subarray(4, 12).toString('latin1');
  if (/^ftyp(heic|heix|hevc|mif1|msf1)/.test(brand)) return true;
  return (head[0] === 0x49 && head[1] === 0x49 && head[2] === 42) || (head[0] === 0x4d && head[1] === 0x4d && head[3] === 42);
}

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 30_000, windowsHide: true, ...(env ? { env } : {}) }, (err) => resolve(!err));
  });
}

// One conversion at a time for each picture, however many places ask for it at once.
const pending = new Map<string, Promise<string | null>>();

/**
 * The path of a JPEG copy of `src`, made if it is not there yet. Null when this
 * computer has nothing that can read the picture.
 */
export function jpegCopy(src: string, dst: string): Promise<string | null> {
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) return Promise.resolve(dst);
  const had = pending.get(dst);
  if (had) return had;
  const job = (async () => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.${process.pid}.tmp.jpg`;
    let ok = false;
    try {
      if (process.platform === 'darwin') {
        // The Mac's own image tool. The long edge is capped so a 48-megapixel photo does not become a 20 MB copy.
        ok = await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '3200', src, '--out', tmp]);
      } else if (process.platform === 'win32') {
        // Windows reads HEIC through its imaging component when the HEIF extension is installed.
        const script =
          'Add-Type -AssemblyName PresentationCore;' +
          '$s=[System.IO.File]::OpenRead($env:JV_SRC);' +
          'try{$d=[System.Windows.Media.Imaging.BitmapDecoder]::Create($s,[System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,[System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)}finally{$s.Close()};' +
          '$e=New-Object System.Windows.Media.Imaging.JpegBitmapEncoder;$e.QualityLevel=82;$e.Frames.Add($d.Frames[0]);' +
          '$o=[System.IO.File]::Create($env:JV_DST);try{$e.Save($o)}finally{$o.Close()}';
        ok = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { ...process.env, JV_SRC: src, JV_DST: tmp });
      } else {
        ok = (await run('heif-convert', ['-q', '82', src, tmp])) || (await run('convert', [src, '-quality', '82', tmp]));
      }
      if (ok && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
        fs.renameSync(tmp, dst);
        return dst;
      }
      return null;
    } catch {
      return null;
    } finally {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* left behind; harmless */ }
      pending.delete(dst);
    }
  })();
  pending.set(dst, job);
  return job;
}
