using UnrealBuildTool;

public class BlazeUnrealEditorTarget : TargetRules
{
    public BlazeUnrealEditorTarget(TargetInfo target) : base(target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.V8;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_9;
        ExtraModuleNames.Add("BlazeUnreal");
    }
}
