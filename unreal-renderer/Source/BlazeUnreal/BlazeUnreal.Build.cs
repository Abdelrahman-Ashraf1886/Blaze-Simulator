using UnrealBuildTool;

public class BlazeUnreal : ModuleRules
{
    public BlazeUnreal(ReadOnlyTargetRules target) : base(target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine" });
        PrivateDependencyModuleNames.AddRange(new[] { "Json", "Networking", "Sockets", "RenderCore", "RHI", "ImageWrapper", "ImageCore", "ProceduralMeshComponent", "GeometryCore" });
    }
}
