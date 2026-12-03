using UnrealBuildTool;

public class BlazeUnrealEditorTarget : TargetRules
{
    public BlazeUnrealEditorTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_6;
        ExtraModuleNames.Add("BlazeUnreal");
    }
}
