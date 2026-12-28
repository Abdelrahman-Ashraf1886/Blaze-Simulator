"""Build, cook and pack the C++ viewer with the campus levels into release/blaze-unreal, where Blaze looks for it. Close Unreal first.

    python package_viewer.py            everything
    python package_viewer.py packonly   only pack again what is already cooked

Only the campus levels are cooked. The other worlds need levels that are not in Git; for those use the command in ../README.md.
360 Total Security refuses new copies of dbghelp.dll and ucrtbase.dll in the project folder, and Unreal then gives up. Nothing is forced past it: the game takes
both from Windows 10 or 11, so those two are left out, as in package_fly.py. The Visual C++ runtime is not part of Windows, so it is put next to the game.
"""
import re, shutil, subprocess, sys, time, winreg
from pathlib import Path
PROJECT = Path(__file__).resolve().parents[1]; OUT = PROJECT.parent / 'release/blaze-unreal'; STAGE = PROJECT / 'Saved/StagedBuilds/Windows'; LOG = PROJECT.parent / 'release/logs/package_viewer.log'
MAPS = ['/Engine/Maps/Entry', *(f'/Game/Blaze/Worlds/{m}' for m in ('Alamein', 'AlameinV9', 'AlameinV9Night', 'PineValley', 'OldTown'))]


def engine():
    for hive, key, name in ((winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\EpicGames\Unreal Engine\5.9', 'InstalledDirectory'), (winreg.HKEY_CURRENT_USER, r'Software\Epic Games\Unreal Engine\Builds', '5.9')):
        try:
            with winreg.OpenKey(hive, key) as k: return Path(winreg.QueryValueEx(k, name)[0])
        except OSError: pass
    raise SystemExit('Unreal Engine 5.9 was not found')


def runtime():
    source = engine() / 'Engine/Binaries/ThirdParty/AppLocalDependencies/Win64/x64/Microsoft.VC.CRT'; files = sorted(source.glob('*.dll'))
    if not {'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'} <= {f.name.lower() for f in files}: raise SystemExit(f'The Visual C++ runtime was not found in {source}')
    for f in files: shutil.copyfile(f, OUT / 'Windows/BlazeUnreal/Binaries/Win64' / f.name)
    shutil.rmtree(OUT / 'Windows/BlazeUnreal/Saved', ignore_errors=True); print(f'Added {len(files)} Visual C++ runtime files')


def finish(text):
    lists = [Path(p) for p in re.findall(r'DumpManifest: (.+?_NonUFSFiles\.txt)', text)]
    if not lists or not list(STAGE.glob('BlazeUnreal/Content/Paks/*.pak')): raise SystemExit(f'Packing stopped before the game files were made, see {LOG}')
    for source, target in re.findall(r'"(.+?)" "(.+?)"', lists[-1].read_text(encoding='utf-8-sig')):
        if Path(source).name.lower() == 'dbghelp.dll': continue
        (STAGE / target).parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(source, STAGE / target)
    if (OUT / 'Windows').exists(): shutil.rmtree(OUT / 'Windows')
    shutil.copytree(STAGE, OUT / 'Windows'); print('Left out: dbghelp.dll (refused by the virus scanner)')


def main():
    steps = ['-skipbuild', '-skipcook'] if sys.argv[1:] == ['packonly'] else ['-build', '-cook']
    command = [str(engine() / 'Engine/Build/BatchFiles/RunUAT.bat'), 'BuildCookRun', f'-project={PROJECT / "BlazeUnreal.uproject"}', '-noP4', '-utf8output', '-platform=Win64', '-clientconfig=Development', *steps, f'-map={"+".join(MAPS)}', '-stage', '-pak', '-nodebuginfo', '-archive', f'-archivedirectory={OUT}', '-unattended']
    LOG.parent.mkdir(parents=True, exist_ok=True); start = time.time()
    with open(LOG, 'w', encoding='utf8') as f: code = subprocess.run(command, stdout=f, stderr=subprocess.STDOUT).returncode
    text = LOG.read_text(encoding='utf8', errors='replace'); stuck = {Path(q).name.lower() for q in re.findall(r'Failed to copy (.+?) to ', text)}
    if code and stuck != {'dbghelp.dll'}: print(*text.splitlines()[-30:], sep='\n'); raise SystemExit(f'Packing failed with code {code}, see {LOG}')
    if code: finish(text)
    runtime()
    size = sum(p.stat().st_size for p in (OUT / 'Windows').rglob('*') if p.is_file()) / 1e6; print(f'Packed in {time.time() - start:.0f} s, {size:.0f} MB: {OUT}')


if __name__ == '__main__': main()
