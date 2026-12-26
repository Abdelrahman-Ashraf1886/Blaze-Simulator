"""Step 15: the drone to fly around with, made as Blueprints because this computer has no C++ compiler. Run in the editor, in any level:

    py "<repo>/unreal-renderer/campus_v9/build_fly.py"

Makes /Game/Blaze/CampusV9/Fly: BP_FlyDrone (flight, collision, chase and on-board camera), BP_FlyHUD (speed, height, keys) and BP_FlyMode, which puts them
together. Only the packaged fly-around uses BP_FlyMode (package_fly.py); Blaze keeps its own game mode, so its flights do not change. The levels are not touched.
This is a simple hover model to look around with, not Blaze's flight dynamics. The graphs are written in Unreal's Blueprint text language.
"""
import importlib, json, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
NEW = json.loads((HERE / 'fly/fly.json').read_text(encoding='utf8')); ART = f'{C.ART}/Fly'; C.DOC['meshes'].update(NEW['meshes']); C.DOC['materials'].update(NEW['materials'])
DRONE, HUD, MODE = (f'{ART}/{n}.{n}' for n in ('BP_FlyDrone', 'BP_FlyHUD', 'BP_FlyMode'))
HOME = (300, 60, 5, 121)         # east, north, up in metres, heading
TOUR = ((300, 74, 8), (262, 126, 8), (285, 122, 36), (170, 180, 40), (98, 132, 26), (108, 96, 11), (178, -22, 30), (300, -20, 26), (470, 62, 18), (447, 90, 8), (455, 70, 34), (345, 55, 24))


def tool(kit, name, **a):
    r = unreal.ToolsetRegistry.execute_tool(f'BlueprintToolsets.{kit}', name, json.dumps(a))
    if r.error or not r.is_complete: raise RuntimeError(f'{name}: {r.error or "did not finish"}')
    return (json.loads(r.value) if r.value else {}).get('returnValue')
def write(asset, text):
    r = tool('BlueprintDslToolset', 'Write', AssetPath=asset, Dsl=text, Scope='')
    for w in (r or {}).get('warnings', []): unreal.log(f'{asset.split(".")[-1]}: {w}')
def new(name, parent):
    if C.ASSETS.does_asset_exist(f'{ART}/{name}'): raise RuntimeError(f'{name}: the old one could not be deleted')      # going on would open a question window and wait for ever
    f = unreal.BlueprintFactory(); f.set_editor_property('parent_class', parent); return C.TOOLS.create_asset(name, ART, unreal.Blueprint, f)


AXIS = '''
(fn `Axis`
  (params (Plus :type "Key Structure") (Minus :type "Key Structure") (Stick :type "Key Structure"))
  (returns (Value :type "Float"))
  (bind _pc (`GameplayStatics.GetPlayerController` 0))
  (return (`KismetMathLibrary.FClamp` (+ (- (select `bool` (`PlayerController.IsInputKeyDown` _pc Plus) :`true` 1.0 :`false` 0.0) (select `bool` (`PlayerController.IsInputKeyDown` _pc Minus) :`true` 1.0 :`false` 0.0)) (`PlayerController.GetInputAnalogKeyState` _pc Stick)) -1.0 1.0)))
'''
EFFECTS = '''
(event `ShowEffects`
  (params (On :type "Boolean"))
  (set `self.Effects` On)
  (bind _night (select `bool` (`KismetStringLibrary.Contains` (`GameplayStatics.GetCurrentLevelName`) "Night") :`true` 1.0 :`false` 0.0))
  (bind _dust (`GameplayStatics.GetAllActorsWithTag` "BlazeCampusV9Effects"))
  (for _one _dust
    (bind _cloud (cast `NiagaraComponent` (`Actor.GetComponentByClass` _one "/Script/Niagara.NiagaraComponent")))
    (`NiagaraComponent.SetVariableFloat` "User.Night" _night :`self` _cloud)
    (`SceneComponent.SetVisibility` On :`self` _cloud)
    (`ActorComponent.SetActive` On true :`self` _cloud))
  (bind _flock (`GameplayStatics.GetAllActorsWithTag` "BlazeCampusV9Birds"))
  (for _bird _flock
    (bind _mesh (cast `SceneComponent` (`Actor.GetComponentByClass` _bird "/Script/Engine.HierarchicalInstancedStaticMeshComponent")))
    (`SceneComponent.SetVisibility` On :`self` _mesh))
  (`SceneComponent.SetVisibility` On :`self` (`self.Dust`))
  (`ActorComponent.SetActive` On true :`self` (`self.Dust`)))
'''
FLIGHT = '''
(event `self.ReceiveBeginPlay`
  (set `self.OnTour` (`KismetSystemLibrary.ParseParam` (`KismetSystemLibrary.GetCommandLine`) "tour"))
  (`Actor.K2_SetActorLocationAndRotation` (`self.Home`) (struct :`Yaw` HEADING))
  (`ActorComponent.SetActive` false :`self` (`self.Onboard`))
  (`self.ShowEffects` true))

(event `self.ReceiveTick`
  (params (DeltaSeconds))
  (bind _dt (`KismetMathLibrary.FMin` DeltaSeconds 0.05))
  (bind _pc (`GameplayStatics.GetPlayerController` 0))
  (bind _here (`Actor.K2_GetActorLocation`))
  (bind _ahead (`Actor.GetActorForwardVector`))
  (bind _side (`Actor.GetActorRightVector`))
  (if (`self.OnTour`)
      (bind _to (- (`|GetArrayItem` (`self.Tour`) (`self.Stop`)) _here))
      (if (< (`KismetMathLibrary.VSize` _to) 700.0)
          (set `self.Stop` (mod (+ (`self.Stop`) 1) (`KismetArrayLibrary.Array_Length` (`self.Tour`)))))
      (set `self.Want` (`KismetMathLibrary.Multiply_VectorFloat` (`KismetMathLibrary.Normal` _to 0.0001) 1100.0))
      (set `self.Turn` (`KismetMathLibrary.FClamp` (* (.yaw (`KismetMathLibrary.NormalizedDeltaRotator` (`KismetMathLibrary.MakeRotFromX` _to) (`Actor.K2_GetActorRotation`))) 1.4) -70.0 70.0))
    (else
      (bind _go (`self.Axis` "W" "S" "Gamepad_RightY"))
      (bind _slide (`self.Axis` "D" "A" "Gamepad_RightX"))
      (bind _rise (`self.Axis` "SpaceBar" "LeftControl" "Gamepad_LeftY"))
      (bind _spin (`self.Axis` "E" "Q" "Gamepad_LeftX"))
      (bind (_mx _my) (`PlayerController.GetInputMouseDelta` _pc))
      (bind _pace (select `bool` (`PlayerController.IsInputKeyDown` _pc "LeftShift") :`true` 2600.0 :`false` 1100.0))
      (set `self.Want` (+ (`KismetMathLibrary.Multiply_VectorFloat` _ahead (* _go _pace)) (`KismetMathLibrary.Multiply_VectorFloat` _side (* _slide _pace)) (`KismetMathLibrary.MakeVector` 0.0 0.0 (* _rise 700.0))))
      (set `self.Turn` (+ (* _spin 80.0) (* _mx 90.0)))
      (set `self.Look` (`KismetMathLibrary.FClamp` (+ (`self.Look`) (* _my 1.5)) -75.0 25.0))))
  (bind _miss (- (`self.Want`) (`self.Velocity`)))
  (set `self.Velocity` (`KismetMathLibrary.VInterpTo` (`self.Velocity`) (`self.Want`) _dt 1.6))
  (`Actor.K2_AddActorWorldRotation` (`KismetMathLibrary.MakeRotator` 0.0 0.0 (* (`self.Turn`) _dt)))
  (bind _hit (`Actor.K2_AddActorWorldOffset` (`KismetMathLibrary.Multiply_VectorFloat` (`self.Velocity`) _dt) true))
  (bind (_blocked _overlap _time _distance _where _impact _normal) (`GameplayStatics.BreakHitResult` _hit))
  (if _blocked
      (set `self.Velocity` (- (`self.Velocity`) (`KismetMathLibrary.Multiply_VectorFloat` _normal (* (`KismetMathLibrary.FMin` (`KismetMathLibrary.Dot_VectorVector` (`self.Velocity`) _normal) 0.0) 1.2))))
      (`Actor.K2_AddActorWorldOffset` (`KismetMathLibrary.Multiply_VectorFloat` _normal 0.5) true))
  (bind _lean (`KismetMathLibrary.Multiply_VectorFloat` (+ (`self.Velocity`) _miss) 0.013))
  (`SceneComponent.K2_SetRelativeRotation` 
    (`KismetMathLibrary.RInterpTo` (`SceneComponent.RelativeRotation` (`self.Body`))
      (`KismetMathLibrary.MakeRotator`
        (`KismetMathLibrary.FClamp` (`KismetMathLibrary.Dot_VectorVector` _lean _side) -28.0 28.0)
        (`KismetMathLibrary.FClamp` (* (`KismetMathLibrary.Dot_VectorVector` _lean _ahead) -1.0) -28.0 28.0)
        0.0)
      _dt 5.0) :`self` (`self.Body`))
  (bind _blade (* _dt 2900.0))
  (`SceneComponent.K2_AddLocalRotation` (`KismetMathLibrary.MakeRotator` 0.0 0.0 _blade) :`self` (links (`self.PropA`) (`self.PropB`)))
  (`SceneComponent.K2_AddLocalRotation` (`KismetMathLibrary.MakeRotator` 0.0 0.0 (* _blade -1.0)) :`self` (links (`self.PropC`) (`self.PropD`)))
  (`SceneComponent.K2_SetRelativeRotation` (`KismetMathLibrary.MakeRotator` 0.0 (`self.Look`) 0.0) :`self` (`self.Arm`))
  (`SceneComponent.K2_SetRelativeRotation` (`KismetMathLibrary.MakeRotator` 0.0 (+ (`self.Look`) 12.0) 0.0) :`self` (`self.Onboard`))
  (bind _under (`Actor.K2_GetActorLocation`))
  (bind _eye (+ _under (`KismetMathLibrary.MakeVector` 0.0 0.0 22.0)))
  (bind (_wall _seen) (`KismetSystemLibrary.LineTraceSingle` _eye (- _eye (`KismetMathLibrary.Multiply_VectorFloat` (`SceneComponent.GetForwardVector` :`self` (`self.Arm`)) 250.0)) "TraceTypeQuery1" true _ "None"))
  (bind (_wb _wo _wt _room) (`GameplayStatics.BreakHitResult` _wall))
  (`SceneComponent.K2_SetRelativeLocation` (`KismetMathLibrary.MakeVector` (select `bool` _wb :`true` (`KismetMathLibrary.FClamp` (- 250.0 _room) 0.0 200.0) :`false` 0.0) 0.0 0.0) :`self` (`self.Chase`))
  (bind (_floor _found) (`KismetSystemLibrary.LineTraceSingle` _under (- _under (`KismetMathLibrary.MakeVector` 0.0 0.0 500.0)) "TraceTypeQuery1" true _ "None"))
  (bind (_b _o _t _d _spot _touch _n _in _pm _what _part) (`GameplayStatics.BreakHitResult` _floor))
  (if _b
      (bind _made (`KismetSystemLibrary.GetObjectName` (`PrimitiveComponent.GetMaterial` 0 :`self` _part)))
      (bind _loose (or (`KismetStringLibrary.Contains` _made "sand") (`KismetStringLibrary.Contains` _made "dirt")))
      (bind _hard (or (`KismetStringLibrary.Contains` _made "asphalt") (`KismetStringLibrary.Contains` _made "paving")))
      (`NiagaraComponent.SetVariableFloat` "User.Ground" (.z _touch) :`self` (`self.Dust`))
      (`NiagaraComponent.SetVariableFloat` "User.Thrust" (select `bool` _loose :`true` 1.0 :`false` (select `bool` _hard :`true` 0.2 :`false` 0.0)) :`self` (`self.Dust`))
    (else (`NiagaraComponent.SetVariableFloat` "User.Thrust" 0.0 :`self` (`self.Dust`)))))

(event `Key|C`
  (:`Pressed`
    (set `self.FromDrone` (not (`self.FromDrone`)))
    (`ActorComponent.SetActive` (`self.FromDrone`) :`self` (`self.Onboard`))
    (`ActorComponent.SetActive` (not (`self.FromDrone`)) :`self` (`self.Chase`))))

(event `Key|H` (:`Pressed` (set `self.Help` (not (`self.Help`)))))
(event `Key|T` (:`Pressed` (set `self.OnTour` (not (`self.OnTour`)))))
(event `Key|Escape` (:`Pressed` (`KismetSystemLibrary.QuitGame` null "Quit" false)))

(event `Key|R`
  (:`Pressed`
    (set `self.Velocity` (0 0 0))
    (`Actor.K2_SetActorLocationAndRotation` (`self.Home`) (struct :`Yaw` HEADING))))

(event `Key|N`
  (:`Pressed`
    (`GameplayStatics.OpenLevel` (select `bool` (`KismetStringLibrary.Contains` (`GameplayStatics.GetCurrentLevelName`) "Night") :`true` "CampusV9_All" :`false` "CampusV9_Night"))))

(event `Key|F` (:`Pressed` (`self.ShowEffects` (not (`self.Effects`)))))
'''
SCREEN = '''
(event `self.ReceiveDrawHUD`
  (params (SizeX) (SizeY))
  (bind _drone (cast `DRONE_CLASS` (`HUD.GetOwningPawn`)))
  (bind _speed (`KismetTextLibrary.Conv_DoubleToText` (/ (`KismetMathLibrary.VSize` (`DRONE_CLASS.Velocity` _drone)) 100.0) "HalfToEven" false true 1 324 0 1))
  (bind _high (`KismetTextLibrary.Conv_DoubleToText` (/ (.z (`Actor.K2_GetActorLocation` :`self` _drone)) 100.0) "HalfToEven" false true 1 324 0 1))
  (bind _line (`KismetStringLibrary.Concat_StrStr` (`KismetStringLibrary.Concat_StrStr` (`KismetTextLibrary.Conv_TextToString` _speed) " m/s     ") (`KismetStringLibrary.Concat_StrStr` (`KismetTextLibrary.Conv_TextToString` _high) " m high")))
  (`HUD.DrawText` _line (struct :`R` 1 :`G` 1 :`B` 1 :`A` 1) 40.0 (- (`KismetMathLibrary.Conv_IntToDouble` SizeY) 70.0) null 1.6 false)
  (if (`DRONE_CLASS.Help` _drone)
      (`HUD.DrawRect` (struct :`A` 0.45) 28.0 28.0 470.0 236.0)
      (for (_text _row) (`|MakeArray` "W A S D   fly        Shift   faster" "Space / Ctrl   up / down" "Q E or mouse   turn, look" "C   camera on the drone" "N   day / night" "F   dust, birds, leaves" "T   automatic tour" "R   back to the start" "H   hide this        Esc   quit" :!type "String")
        (`HUD.DrawText` _text (struct :`R` 1 :`G` 1 :`B` 1 :`A` 1) 42.0 (+ 38.0 (* (`KismetMathLibrary.Conv_IntToDouble` _row) 24.0)) null 1.2 false))))
'''


def drone():
    shared = {k: C.material(k, C.DOC['materials'][k]) for k in (*NEW['materials'], 'silver')}; body, prop = (C.mesh(k, shared) for k in ('drone_body', 'drone_prop')); bp = new('BP_FlyDrone', unreal.Pawn); subs = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem); lib = unreal.SubobjectDataBlueprintFunctionLibrary; handles = subs.k2_gather_subobject_data_for_blueprint(bp); actor = handles[0]
    def add(name, cls, parent, **values):
        h, why = subs.add_new_subobject(unreal.AddNewSubobjectParams(parent_handle=parent, new_class=cls, blueprint_context=bp)); c = lib.get_associated_object(subs.k2_find_subobject_data_from_handle(h))
        if not c: raise RuntimeError(f'{name}: {why}')
        subs.rename_subobject(h, unreal.Text(name)); [c.set_editor_property(k, v) for k, v in values.items()]; return h, c
    hull, c = add('Hull', unreal.SphereComponent, actor, sphere_radius=34.0); c.set_collision_profile_name('BlockAllDynamic'); c.set_editor_property('trace_complex_on_move', True); default = next(h for h in subs.k2_gather_subobject_data_for_blueprint(bp) if 'DefaultSceneRoot' in str(lib.get_variable_name(lib.get_data(h)))) ; subs.make_new_scene_root(actor, hull, bp)
    b, c = add('Body', unreal.StaticMeshComponent, hull, static_mesh=body); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); a = NEW['arm'] * 100
    for name, x, y in (('PropA', a, a), ('PropB', -a, -a), ('PropC', a, -a), ('PropD', -a, a)): _, c = add(name, unreal.StaticMeshComponent, b, static_mesh=prop, relative_location=unreal.Vector(x, y, NEW['prop_z'] * 100)); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
    # the arm's own test uses the simple shapes, which fill the buildings in; the tick looks backwards along the real walls instead and moves the camera in
    arm, _ = add('Arm', unreal.SpringArmComponent, hull, target_arm_length=230.0, enable_camera_lag=True, camera_lag_speed=6.0, camera_lag_max_distance=45.0, enable_camera_rotation_lag=True, camera_rotation_lag_speed=7.0, do_collision_test=False, target_offset=unreal.Vector(0, 0, 22)); add('Chase', unreal.CameraComponent, arm, field_of_view=80.0); add('Onboard', unreal.CameraComponent, b, field_of_view=90.0, relative_location=unreal.Vector(24, 0, -6), auto_activate=False); add('Dust', unreal.NiagaraComponent, hull, asset=C.ASSETS.load_asset(f'{C.ART}/Effects/NS_DroneDust'), auto_activate=False)
    for name, kind in dict(Velocity='Vector', Want='Vector', Home='Vector', Tour='Array of Vector Structure', Stop='int', Turn='float', Look='float', OnTour='bool', FromDrone='bool', Effects='bool', Help='bool').items(): tool('BlueprintToolset', 'AddVariable', Blueprint=dict(refPath=DRONE), VariableName=name, TypeName=kind)
    tool('BlueprintToolset', 'AddFunctionGraph', Blueprint=dict(refPath=DRONE), GraphName='Axis'); unreal.BlueprintEditorLibrary.compile_blueprint(bp); write(DRONE, AXIS); unreal.BlueprintEditorLibrary.compile_blueprint(bp); write(DRONE, EFFECTS); unreal.BlueprintEditorLibrary.compile_blueprint(bp); write(DRONE, FLIGHT.replace('HEADING', str(-float(HOME[3])))); tool('BlueprintToolset', 'CompileBlueprint', Blueprint=dict(refPath=DRONE), bWarningsAsErrors=False)
    d = unreal.get_default_object(bp.generated_class()); at = lambda p: unreal.Vector(p[0] * 100, -p[1] * 100, p[2] * 100); [d.set_editor_property(k, v) for k, v in dict(Home=at(HOME), Tour=[at(p) for p in TOUR], Look=-8.0, Help=True, auto_possess_player=unreal.AutoReceiveInput.PLAYER0).items()]; C.ASSETS.save_loaded_asset(bp, False); return bp


def main():
    # The drone, the display and the game mode point at each other, and Unreal cannot delete such a ring once it is loaded. So they are always made from nothing, in an empty folder.
    old = [n for n in ('BP_FlyDrone', 'BP_FlyHUD', 'BP_FlyMode') if C.ASSETS.does_asset_exist(f'{ART}/{n}')]
    if old: raise RuntimeError(f'{", ".join(old)} exist already. Close Unreal, delete the folder Content/Blaze/CampusV9/Fly, start Unreal and run this again')
    bp = drone(); hud = new('BP_FlyHUD', unreal.HUD); write(HUD, SCREEN.replace('DRONE_CLASS', DRONE.rsplit('.', 1)[0])); tool('BlueprintToolset', 'CompileBlueprint', Blueprint=dict(refPath=HUD), bWarningsAsErrors=False); C.ASSETS.save_loaded_asset(hud, False)
    mode = new('BP_FlyMode', unreal.GameModeBase); d = unreal.get_default_object(mode.generated_class()); d.set_editor_property('default_pawn_class', bp.generated_class()); d.set_editor_property('hud_class', hud.generated_class()); C.ASSETS.save_loaded_asset(mode, False); unreal.log('V9 fly: drone, display and game mode made')


if __name__ == '__main__': main()
