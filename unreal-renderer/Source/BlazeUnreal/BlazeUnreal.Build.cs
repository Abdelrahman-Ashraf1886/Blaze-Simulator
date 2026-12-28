using UnrealBuildTool;

public class BlazeUnreal : ModuleRules
{
    public BlazeUnreal(ReadOnlyTargetRules target) : base(target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine" });
        PrivateDependencyModuleNames.AddRange(new[] { "Json", "Networking", "Sockets", "RenderCore", "RHI", "ImageWrapper", "ImageCore", "ProceduralMeshComponent", "GeometryCore", "Slate", "SlateCore" });
        if (target.Platform == UnrealTargetPlatform.Win64)
        {
            // BlazeVideoStream shares Direct3D 12 textures. BlazeControlClient asks Windows which process it talks to.
            PrivateDependencyModuleNames.Add("D3D12RHI");
            AddEngineThirdPartyPrivateStaticDependencies(target, "DX12");
            PublicSystemLibraries.Add("iphlpapi.lib");
        }
    }
}
