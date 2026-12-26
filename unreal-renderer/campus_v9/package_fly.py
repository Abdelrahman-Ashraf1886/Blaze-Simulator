"""Step 15: pack the campus as a game of its own to fly around in. Run outside Unreal, with the editor closed:

    python unreal-renderer/campus_v9/package_fly.py [folder for the game]          default: unreal-renderer/Saved/FlyGame

This computer has no C++ compiler, and the fly-around needs none of Blaze's C++. So a small second project is made in Saved/Fly, with the same Content folder
(linked, not copied) and Unreal's ready-made game program. Blaze's own project, its settings and its game mode are not touched.
"""
import json, os, re, shutil, subprocess, sys, time
from pathlib import Path
HERE = Path(__file__).resolve().parent; ROOT = HERE.parent; WORK = ROOT / 'Saved/Fly/CampusFly'; OUT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'Saved/FlyGame'
MODE = '/Game/Blaze/CampusV9/Fly/BP_FlyMode.BP_FlyMode_C'; DAY, NIGHT = '/Game/Blaze/Worlds/CampusV9_All', '/Game/Blaze/Worlds/CampusV9_Night'
ENGINE = f'''[/Script/EngineSettings.GameMapsSettings]
GameDefaultMap={DAY}
EditorStartupMap={DAY}
GlobalDefaultGameMode={MODE}

[/Script/Engine.RendererSettings]
r.DefaultFeature.AutoExposure=False
r.DefaultFeature.MotionBlur=False
r.GenerateMeshDistanceFields=True
r.VSync=0

[/Script/Engine.UserInterfaceSettings]
bAllowHighDPIInGameMode=True

[/Script/WindowsTargetPlatform.WindowsTargetSettings]
DefaultGraphicsRHI=DefaultGraphicsRHI_DX12
-D3D12TargetedShaderFormats=PCD3D_SM5
+D3D12TargetedShaderFormats=PCD3D_SM6
-D3D11TargetedShaderFormats=PCD3D_SM5
'''
GAME = f'''[/Script/EngineSettings.GeneralProjectSettings]
ProjectName=Alamein Campus Fly-around

[/Script/UnrealEd.ProjectPackagingSettings]
+MapsToCook=(FilePath="{DAY}")
+MapsToCook=(FilePath="{NIGHT}")
bShareMaterialShaderCode=True
'''


def engine():
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'SOFTWARE\Epic Games\Unreal Engine\Builds') as k: return Path(winreg.QueryValueEx(k, '5.9')[0])


def finish(text):
    """360 Total Security on the owner's laptop refuses a new dbghelp.dll in the project folder, and Unreal then gives up. That file only makes crash reports readable,
    and the game takes the one of Windows without it. So it is left out: the rest of Unreal's own list of files is copied here. Vulkan's test layers are left out too."""
    stage = WORK / 'Saved/StagedBuilds/Windows'; lists = [Path(p) for p in re.findall(r'DumpManifest: (.+?_NonUFSFiles\.txt)', text)]
    if not lists or not list(stage.glob('CampusFly/Content/Paks/*.ucas')): raise SystemExit('Packing stopped before the game files were made')
    for source, target in re.findall(r'"(.+?)" "(.+?)"', lists[-1].read_text(encoding='utf-8-sig')):
        if Path(source).name.lower() == 'dbghelp.dll' or '/Vulkan/' in target: continue
        (stage / target).parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(source, stage / target)
    shutil.copytree(stage, OUT / 'Windows', dirs_exist_ok=True); print('Left out: dbghelp.dll (refused by the virus scanner) and the Vulkan test layers')


def main():
    (WORK / 'Config').mkdir(parents=True, exist_ok=True); (WORK / 'Config/DefaultEngine.ini').write_text(ENGINE, encoding='utf8'); (WORK / 'Config/DefaultGame.ini').write_text(GAME, encoding='utf8')
    (WORK / 'CampusFly.uproject').write_text(json.dumps(dict(FileVersion=3, EngineAssociation='5.9', Category='', Description='Fly around the V9 campus', Plugins=[dict(Name='PythonScriptPlugin', Enabled=False)]), indent=2), encoding='utf8')
    if not (WORK / 'Content').exists(): subprocess.run(['cmd', '/c', 'mklink', '/J', str(WORK / 'Content'), str(ROOT / 'Content')], check=True)
    log = ROOT / 'Saved/Fly/package.log'; start = time.time()
    command = [str(engine() / 'Engine/Build/BatchFiles/RunUAT.bat'), 'BuildCookRun', f'-project={WORK / "CampusFly.uproject"}', '-noP4', '-utf8output', '-platform=Win64', '-clientconfig=Development', '-nocompile', '-nocompileeditor', '-skipbuild', '-installed', '-cook', f'-map={DAY}+{NIGHT}', '-stage', '-pak', '-iostore', '-compressed', '-archive', f'-archivedirectory={OUT}', '-unattended', '-nodebuginfo']
    with open(log, 'w', encoding='utf8') as f: code = subprocess.run(command, stdout=f, stderr=subprocess.STDOUT, env={**os.environ, 'uebp_LOCAL_ROOT': str(engine())}).returncode
    text = log.read_text(encoding='utf8', errors='replace'); stuck = {q for q in re.findall(r'Failed to copy (.+?) to ', text)}
    if code and (not stuck or any(Path(q).name.lower() != 'dbghelp.dll' for q in stuck)): print(*text.splitlines()[-40:], sep='\n'); raise SystemExit(f'Packing failed with code {code}, see {log}')
    if code: finish(text)
    size = sum(p.stat().st_size for p in OUT.rglob('*') if p.is_file()) / 1e6; print(f'Packed in {time.time() - start:.0f} s, {size:.0f} MB: {OUT}')


if __name__ == '__main__': main()
