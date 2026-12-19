# New Alamein in Unreal Engine 5.6

Export an Alamein flight model through Blaze. Pass that model to the renderer with `-BlazeModel=<path>`. The raw `alamein-colliders.json` is input to the model exporter, not a flight model.

- **Geometry preview.** With no campus package, the renderer uses the existing procedural world path. The V8 export contains 1,075 boxes and 165 cylinders. The campus-only limit is 2,048 obstacles. A 1,600 m square plane has its top at the local zero height. The exporter converts each yaw to an XYZW quaternion. The renderer reflects Y and converts metres to centimetres once. The preview illustrates collision geometry. It lacks authored glass, foliage, signage and interior lighting.
- **Authored scene.** For the optional V8 authoring kit, keep `BlazeAlamein/Unreal/build_alamein.py` beside its geometry, textures, JSON manifests and `axis_fit.py`. From the extracted kit, run `python Checks/verify.py`. Use a clean authoring copy of the built Unreal project with the Python Editor Script Plugin and Editor Scripting Utilities enabled. Import the pilot scene first and inspect the seven ENG cameras. For the full import, unset `BLAZE_ALAMEIN_PILOT` and run the commandlet again.

```powershell
$env:BLAZE_ALAMEIN_PILOT = '1'
& $ue $project -run=pythonscript "-script=$kit\Unreal\build_alamein.py" -unattended -stdout -AllowCommandletRendering
# Review /Game/Blaze/Worlds/AlameinPilot in the editor before continuing.
Remove-Item Env:BLAZE_ALAMEIN_PILOT
& $ue $project -run=pythonscript "-script=$kit\Unreal\build_alamein.py" -unattended -stdout -AllowCommandletRendering
```

Set `$ue` to UnrealEditor-Cmd.exe, `$project` to the absolute path of BlazeUnreal.uproject and `$kit` to the extracted BlazeAlamein folder. Skip the kit's legacy source patch generator for this integration. The importer can reuse old assets, so verify the correct revision and collider alignment.

The authored path requires `visualization.authoredWorld=true` and an available `/Game/Blaze/Worlds/Alamein` package. Include the full level in your local cook when packaging it. The default cook list is unchanged. Check the runtime log for the actual loaded level. Missing packages fall back to geometry. A present package that fails to stream stays a visible error. Test both paths using the same vehicle, pose and export. Inspect the door, angled walls and aircraft wing in each. Rust/Rapier owns contacts in either mode.
