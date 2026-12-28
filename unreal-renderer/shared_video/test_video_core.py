"""Compiles and runs video_core_test.cpp with Visual Studio. No Unreal Engine needed: python test_video_core.py"""
import os, subprocess, sys, tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
vswhere = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft Visual Studio/Installer/vswhere.exe'
found = subprocess.run([vswhere, '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], capture_output=True, text=True).stdout.strip()
if not found: raise SystemExit('No Visual Studio C++ tools were found')
with tempfile.TemporaryDirectory() as folder:
    script = Path(folder) / 'build.cmd'
    script.write_text(f'@call "{found}\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul || exit /b 1\n@cl /nologo /std:c++17 /permissive- /utf-8 /EHsc /W4 /WX /I "{here.parent / "Source/BlazeUnreal"}" "{here / "video_core_test.cpp"}" /Fe:video_core_test.exe\n', encoding='mbcs')
    if subprocess.run(['cmd', '/d', '/c', str(script)], cwd=folder).returncode: raise SystemExit('video_core_test.cpp did not compile')
    result = subprocess.run([Path(folder) / 'video_core_test.exe'], capture_output=True, text=True); print(result.stdout, end='')
sys.exit(result.returncode)
