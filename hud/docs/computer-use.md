# Computer Use Python Requirement

On Windows, `computer_use` runs `scripts/dist/computer_use.exe` when that bundled
binary is present. When it is absent, Jarvis falls back to
`scripts/computer_use.py` and needs Python 3 plus these packages:

```powershell
py -3 -m pip install openai pillow mss pyautogui
```

For source or self-hosted development, install Python 3 from python.org and
select **Add python.exe to PATH**, then restart Jarvis. This is the working fix
in the current checkout. Jarvis also probes the Windows `py -3` launcher and
common Python installation folders, but adding Python to PATH is the reliable
setup.

For a packaged Windows app, `npm run build:python` is intended to create
`scripts/dist/computer_use.exe` and bundle the Python dependencies so end users
do not need Python. However, this checkout declares that npm script but does not
contain its target, `electron-scripts/build-python.js`, and has no
`scripts/dist` output. Therefore `npm run build:python` currently fails and must
not be treated as a working fix until that build script is restored.
