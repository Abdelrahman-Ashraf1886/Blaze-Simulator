"""Compiles and runs follow_camera_test.cpp with Visual Studio. No Unreal Engine needed.

    python test_follow_camera.py                   the camera rules
    python test_follow_camera.py model.json ...    also thousands of short flights between the collision shapes of these flight models
"""
import json, os, subprocess, sys, tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
vswhere = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft Visual Studio/Installer/vswhere.exe'
found = subprocess.run([vswhere, '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], capture_output=True, text=True).stdout.strip()
if not found: raise SystemExit('No Visual Studio C++ tools were found')


def shapes(path, out):
    model = json.loads(Path(path).read_text(encoding='utf8')); world = model['twinWorldId']; e = model['flightStart']['environment']
    framing = (3.001, 1.06, .96) if world.startswith('alamein') else (2.897, .98, .58) if world in ('pine-valley', 'old-town') else (2.671, .95, 0)
    rows = [('F', *framing)]
    if t := e.get('terrain'):
        c = t['cellSizeM']; rows += [('T', t['rows'], t['columns'], t['cornerM'][0] + c / 2, t['cornerM'][1] + c / 2 + (t['rows'] - 1) * c, c), t['heightsM']]
    elif e.get('ground'): rows.append(('G',))
    for o in e['obstacles']:
        round_ = o.get('type') == 'cylinder'; half = (o['radius'], o['radius'], o['height'] / 2) if round_ else o['halfExtents']
        rows.append(('C' if round_ else 'B', *o['center'], *o['quaternion'], *half))
    out.write_text('\n'.join(' '.join(map(str, r)) for r in rows))


with tempfile.TemporaryDirectory() as folder:
    script = Path(folder) / 'build.cmd'
    script.write_text(f'@call "{found}\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1\n@cl /nologo /O2 /std:c++17 /permissive- /utf-8 /EHsc /W4 /WX /I "{here.parent / "Source/BlazeUnreal"}" "{here / "follow_camera_test.cpp"}" /Fe:follow_camera_test.exe\n', encoding='mbcs')
    if subprocess.run(['cmd', '/d', '/c', str(script)], cwd=folder).returncode: raise SystemExit('follow_camera_test.cpp did not compile')
    names = []
    for path in sys.argv[1:]: names.append(Path(path).stem + '.txt'); shapes(path, Path(folder) / names[-1])
    result = subprocess.run([Path(folder) / 'follow_camera_test.exe', *names], cwd=folder, capture_output=True, text=True); print('\n'.join(result.stdout.splitlines()[-25:]))
sys.exit(result.returncode)
