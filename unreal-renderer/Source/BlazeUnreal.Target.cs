using UnrealBuildTool;

public class BlazeUnrealTarget : TargetRules
{
    public BlazeUnrealTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V8;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_9;
        ExtraModuleNames.Add("BlazeUnreal");
    }
}
