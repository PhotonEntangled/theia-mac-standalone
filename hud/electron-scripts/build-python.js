'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const packages = ['openai', 'pillow', 'mss', 'pyautogui'];
const modules = ['openai', 'PIL', 'mss', 'pyautogui'];
const checkOnly = process.argv.includes('--check');
const voiceDepsOnly = process.argv.includes('--voice-deps-only');

function runnable(command, args) {
  const result = spawnSync(command, [...args, '--version'], { encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? { command, args } : null;
}

function findPython() {
  if (process.env.JARVIS_PYTHON) {
    const configured = runnable(process.env.JARVIS_PYTHON, []);
    if (configured) return configured;
  }
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [command, args] of candidates) {
    const found = runnable(command, args);
    if (found) return found;
  }
  return null;
}

function hasModule(python, moduleName) {
  const result = spawnSync(python.command, [...python.args, '-c', `import importlib.util,sys;sys.exit(0 if importlib.util.find_spec(${JSON.stringify(moduleName)}) else 1)`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return result.status === 0;
}

function install(python, missingPackages) {
  console.log(`[build-python] Installing ${missingPackages.join(', ')}.`);
  const result = spawnSync(python.command, [...python.args, '-m', 'pip', 'install', ...missingPackages], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const python = findPython();
if (!python) {
  const message = '[build-python] Python 3 was not found on PATH. Install Python 3 and enable "Add python.exe to PATH".';
  if (checkOnly) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}

const missing = packages.filter((_, index) => !hasModule(python, modules[index]));
if (missing.length > 0) {
  if (checkOnly) {
    console.error(`[build-python] Missing Python packages: ${missing.join(', ')}.`);
    process.exit(1);
  }
  install(python, missing);
}

if (!voiceDepsOnly) {
  const binary = path.join('scripts', 'dist', process.platform === 'win32' ? 'computer_use.exe' : 'computer_use');
  if (!fs.existsSync(binary)) {
    console.warn(`[build-python] ${binary} is not bundled in this checkout; Jarvis will use scripts/computer_use.py with Python on PATH.`);
  }
}

console.log(`[build-python] Python source-run dependencies are ready: ${packages.join(', ')}.`);
