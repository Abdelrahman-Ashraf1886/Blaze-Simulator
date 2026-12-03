using UnrealBuildTool;

public class BlazeUnrealTarget : TargetRules
{
    public BlazeUnrealTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_6;
        ExtraModuleNames.Add("BlazeUnreal");
    }
}
