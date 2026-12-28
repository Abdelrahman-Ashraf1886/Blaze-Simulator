#include "BlazeRenderGameMode.h"

#include "Async/Async.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Common/UdpSocketBuilder.h"
#include "CompGeom/ConvexHull3.h"
#include "Components/LightComponent.h"
#include "Components/RectLightComponent.h"
#include "Engine/RectLight.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/ExponentialHeightFog.h"
#include "Components/SceneCaptureComponent2D.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Engine/DirectionalLight.h"
#include "Engine/GameViewportClient.h"
#include "Engine/Level.h"
#include "Engine/LevelStreamingDynamic.h"
#include "Engine/StaticMesh.h"
#include "Engine/TextureRenderTarget2D.h"
#include "Engine/Texture2D.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "HAL/IConsoleManager.h"
#include "HAL/PlatformMisc.h"
#include "ImageUtils.h"
#include "ImageCore.h"
#include "IPAddress.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/CommandLine.h"
#include "Misc/Base64.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"
#include "ProceduralMeshComponent.h"
#include "SocketSubsystem.h"
#include "Sockets.h"
#include "UnrealClient.h"

DEFINE_LOG_CATEGORY_STATIC(LogBlazeRenderer, Log, All);

namespace
{
constexpr int32 Width = 640;
constexpr int32 Height = 360;
constexpr uint16 Port = 14681;
constexpr int32 MaxPacket = 16 * 1024;
constexpr double CapturePeriodS = 0.2;

TSharedPtr<FJsonObject> ParseObject(const FString& Text)
{
    TSharedPtr<FJsonObject> Object;
    FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object);
    return Object;
}

const FJsonObject* ObjectField(const FJsonObject& Object, const TCHAR* Key)
{
    const TSharedPtr<FJsonObject>* Out = nullptr;
    return Object.TryGetObjectField(Key, Out) && Out ? Out->Get() : nullptr;
}

bool Numbers(const FJsonObject& Object, const TCHAR* Key, TArrayView<double> Out)
{
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    if (!Object.TryGetArrayField(Key, Values) || !Values || Values->Num() != Out.Num())
    {
        return false;
    }
    for (int32 Index = 0; Index < Out.Num(); ++Index)
    {
        if (!(*Values)[Index]->TryGetNumber(Out[Index]) || !FMath::IsFinite(Out[Index]))
        {
            return false;
        }
    }
    return true;
}

bool VectorField(const FJsonObject& Object, const TCHAR* Key, FVector& Out)
{
    double Values[3];
    if (!Numbers(Object, Key, MakeArrayView(Values))) return false;
    Out = FVector(Values[0], Values[1], Values[2]);
    return true;
}

FVector ToUnrealPosition(FVector Metres)
{
    return FVector(Metres.X, -Metres.Y, Metres.Z) * 100.0;
}

bool RotationField(const FJsonObject& Object, FQuat& Out)
{
    double Q[4];
    if (!Numbers(Object, TEXT("quaternion"), MakeArrayView(Q))) return false;
    // Reflection in Y. Quaternion vector components are axial vectors.
    Out = FQuat(-Q[0], Q[1], -Q[2], Q[3]);
    if (FMath::Abs(Out.SizeSquared() - 1.0) > 0.01) return false;
    Out.Normalize();
    return true;
}

FLinearColor ColorField(const FJsonObject* Object, const FString& Key, const FLinearColor Fallback)
{
    FString Color;
    return Object && Object->TryGetStringField(Key, Color) && Color.Len() == 7
        ? FLinearColor::FromSRGBColor(FColor::FromHex(Color)) : Fallback;
}

TArray<TSharedPtr<FJsonValue>> JsonNumbers(std::initializer_list<double> Values)
{
    TArray<TSharedPtr<FJsonValue>> Result;
    for (double Value : Values) Result.Add(MakeShared<FJsonValueNumber>(Value));
    return Result;
}

bool ValidSession(const FString& Session)
{
    if (Session.IsEmpty() || Session.Len() > 40) return false;
    for (TCHAR Character : Session)
    {
        if (!FChar::IsDigit(Character) && Character != TEXT('-')) return false;
    }
    return true;
}

void MakeRoot(AActor* Actor)
{
    USceneComponent* Root = NewObject<USceneComponent>(Actor);
    Actor->SetRootComponent(Root);
    Root->RegisterComponent();
}

bool IsCampus(const FString& WorldId)
{
    return WorldId == TEXT("alamein") || WorldId == TEXT("alamein-v9");
}

bool IsValley(const FString& WorldId) { return WorldId == TEXT("pine-valley"); }
bool IsTown(const FString& WorldId) { return WorldId == TEXT("old-town"); }

// Worlds that only open with their own level, tagged with the collision it was built from.
bool IsTagged(const FString& WorldId) { return IsCampus(WorldId) || IsValley(WorldId) || IsTown(WorldId); }

void CampusLaunchFailed()
{
    // Leave the editor running if this happens inside a development PIE session.
    if (!GIsEditor) FPlatformMisc::RequestExitWithStatus(false, 42, TEXT("Blaze.Alamein.Load"));
}
}

ABlazeRenderGameMode::ABlazeRenderGameMode()
{
    PrimaryActorTick.bCanEverTick = true;
    DefaultPawnClass = nullptr;
}

void ABlazeRenderGameMode::BeginPlay()
{
    Super::BeginPlay();
    FString File, Text;
    FParse::Value(FCommandLine::Get(), TEXT("BlazeModel="), File);
    const TSharedPtr<FJsonObject> Model = FFileHelper::LoadFileToString(Text, *File) ? ParseObject(Text) : nullptr;
    if (!Model || !Model->TryGetStringField(TEXT("twinProjectId"), ProjectId) || ProjectId.IsEmpty()
        || !Model->TryGetStringField(TEXT("twinWorldId"), WorldId)
        || (WorldId != TEXT("warehouse") && WorldId != TEXT("forest") && WorldId != TEXT("city-street")
            && !IsTagged(WorldId) && WorldId != TEXT("project")))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Pass -BlazeModel= with a supported world or project exported from Blaze."));
        return;
    }

    bControlRequired = FBlazeControlClient::IsRequested(FCommandLine::Get());
    Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube"));
    Cylinder = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder"));
    ShapeMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Cube || !Cylinder)
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Engine basic-shape assets could not be loaded."));
        return;
    }
    const TCHAR* SurfacePath = nullptr;
    if (WorldId == TEXT("forest")) SurfacePath = TEXT("/Game/Blaze/Surfaces/ForestSoil/M_ForestSoil.M_ForestSoil");
    else if (WorldId == TEXT("warehouse")) SurfacePath = TEXT("/Game/Blaze/Surfaces/Concrete/M_Concrete.M_Concrete");
    else if (WorldId == TEXT("city-street")) SurfacePath = TEXT("/Game/Blaze/Surfaces/Asphalt/M_Asphalt.M_Asphalt");
    if (SurfacePath) SurfaceMaterial = LoadObject<UMaterialInterface>(nullptr, SurfacePath);
    const FJsonObject* Visual = ObjectField(*Model, TEXT("visualization"));
    bool bAuthoredWarehouse = false;
    if (WorldId == TEXT("warehouse") && Visual)
        Visual->TryGetBoolField(TEXT("authoredWarehouse"), bAuthoredWarehouse);
    const TCHAR* AuthoredMap = bAuthoredWarehouse ? TEXT("/Game/Blaze/Worlds/WarehouseHangar") : nullptr;
    // Only an explicit authoredWorld=false asks for the contact-debug view of Alamein.
    bool bAuthoredWorld = IsTagged(WorldId);
    bool bCarlaTown = false;
    if (Visual) Visual->TryGetBoolField(TEXT("authoredWorld"), bAuthoredWorld);
    if (bAuthoredWorld && WorldId == TEXT("city-street"))
    {
        FString AuthoredCity;
        Visual->TryGetStringField(TEXT("authoredCity"), AuthoredCity);
        bCarlaTown = AuthoredCity == TEXT("carla-town10");
        AuthoredMap = bCarlaTown
            ? TEXT("/Game/Blaze/Worlds/CarlaTown10") : TEXT("/Game/Blaze/Worlds/HelsinkiCity");
    }
    if (bAuthoredWorld && WorldId == TEXT("forest")) AuthoredMap = TEXT("/Game/Blaze/Worlds/PineForest");
    if (bAuthoredWorld && IsTagged(WorldId))
    {
        bool bNight = false;
        if (Visual) Visual->TryGetBoolField(TEXT("campusNight"), bNight);
        AuthoredMap = IsValley(WorldId) ? TEXT("/Game/Blaze/Worlds/PineValley")
            : IsTown(WorldId) ? TEXT("/Game/Blaze/Worlds/OldTown")
            : WorldId == TEXT("alamein") ? TEXT("/Game/Blaze/Worlds/Alamein")
            : bNight ? TEXT("/Game/Blaze/Worlds/AlameinV9Night") : TEXT("/Game/Blaze/Worlds/AlameinV9");
        if (!FPackageName::DoesPackageExist(FString(AuthoredMap)))
        {
            UE_LOG(LogBlazeRenderer, Error, TEXT("%s is absent. Run build_alamein.py, campus_v9/build_flight.py, pine_valley/build_valley.py or city_block/build_city.py and cook the viewer."), AuthoredMap);
            CampusLaunchFailed();
            return;
        }
    }
    if (AuthoredMap)
    {
        bool bRequested = false;
        auto* Level = ULevelStreamingDynamic::LoadLevelInstance(this,
            AuthoredMap, FVector::ZeroVector, FRotator::ZeroRotator, bRequested);
        if (bRequested && Level) GetWorld()->FlushLevelStreaming();
        if (!Level || !Level->GetLoadedLevel())
        {
            UE_LOG(LogBlazeRenderer, Error, TEXT("The cooked level %s could not be loaded."), AuthoredMap);
            if (IsTagged(WorldId)) CampusLaunchFailed();
            return;
        }
        // The package on disk. The loaded copy itself has a generated instance name.
        LoadedLevel = Level->PackageNameToLoad.ToString();
        if (IsTagged(WorldId) && (LoadedLevel != AuthoredMap || !(IsValley(WorldId)
            ? MatchesValley(*Level->GetLoadedLevel(), *Model) : IsTown(WorldId)
            ? LoadTown(*Level->GetLoadedLevel(), *Model) : LoadCampus(Level->GetLoadedLevel(), *Model))))
        {
            UE_LOG(LogBlazeRenderer, Error, TEXT("The level, source tag or mover setup does not match the flight."));
            CampusLaunchFailed();
            return;
        }
        UE_LOG(LogBlazeRenderer, Display, TEXT("Loaded authored level %s."), AuthoredMap);
    }
    Scene = GetWorld()->SpawnActor<AActor>();
    MakeRoot(Scene);
    if ((!AuthoredMap && !LoadWorld(Model)) || !CreateAircraft(Model))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Invalid world geometry, motor layout, or camera in the Blaze model."));
        return;
    }

    if (bCarlaTown)
    {
        // The embedded offscreen view needs readable surfaces in deep street shadows.
        for (const float Yaw : {45.0f, 145.0f, 260.0f})
        {
            auto* Fill = GetWorld()->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-55, Yaw, 0));
            auto* Light = Fill->GetLightComponent();
            Light->SetMobility(EComponentMobility::Movable);
            Light->SetCastShadows(false);
            Light->SetIntensity(2.5f);
        }
    }

    if (!AuthoredMap)
    {
        ADirectionalLight* Sun = GetWorld()->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-55, -30, 0));
        Sun->GetLightComponent()->SetMobility(EComponentMobility::Movable);
        Sun->GetLightComponent()->SetIntensity(4.0f);
        ADirectionalLight* Fill = GetWorld()->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-25, 135, 0));
        Fill->GetLightComponent()->SetMobility(EComponentMobility::Movable);
        Fill->GetLightComponent()->SetIntensity(1.2f);
        Fill->GetLightComponent()->SetCastShadows(false);

        if (WorldId == TEXT("warehouse"))
        {
            Sun->GetLightComponent()->SetIntensity(0.55f);
            Fill->GetLightComponent()->SetIntensity(0.8f);
            for (int32 Bay = -2; Bay <= 2; ++Bay)
            {
                const double X = Bay * 1150.0;
                AddBox(Scene, FVector(X, 0, 770), FQuat::Identity, FVector(16, 4550, 30), FLinearColor(0.12, 0.15, 0.18));
                for (double Y : {-900.0, 900.0})
                {
                    const FVector Fixture(X, Y, 745);
                    AddBox(Scene, Fixture, FQuat::Identity, FVector(230, 65, 10), FLinearColor(0.93, 0.95, 0.91));
                    ARectLight* Lamp = GetWorld()->SpawnActor<ARectLight>(Fixture - FVector(0, 0, 10), FRotator(-90, 0, 0));
                    auto* Light = CastChecked<URectLightComponent>(Lamp->GetLightComponent());
                    Light->SetMobility(EComponentMobility::Movable);
                    Light->SetSourceWidth(220.0f);
                    Light->SetSourceHeight(55.0f);
                    Light->SetAttenuationRadius(1450.0f);
                    Light->SetIntensity(15000.0f);
                    Light->SetCastShadows(false);
                }
            }
        }
    }

    ChaseCamera = GetWorld()->SpawnActor<ACameraActor>();
    PrepareFollowCamera(*Model);
    ReadVideoOptions();
    if (FParse::Value(FCommandLine::Get(), TEXT("BlazePreview="), PreviewPath) && !PreviewPath.IsEmpty()
        && (IsTagged(WorldId) || VideoMode != EVideoMode::None))
    {
        // Scene captures are drawn without Lumen: shade and night turn black, and the whole campus is drawn a second time.
        bPreviewMainView = true;
        MainViewHandle = UGameViewportClient::OnScreenshotCaptured().AddUObject(this, &ABlazeRenderGameMode::SavePreview);
        IConsoleVariable* Scale = IConsoleManager::Get().FindConsoleVariable(TEXT("r.ScreenPercentage"));
        if (Scale && VideoMode == EVideoMode::None) Scale->Set(100.0f);
    }
    else if (!PreviewPath.IsEmpty())
    {
        PreviewTarget = NewObject<UTextureRenderTarget2D>(this);
        PreviewTarget->RenderTargetFormat = RTF_RGBA8_SRGB;
        PreviewTarget->InitAutoFormat(960, 540);
        PreviewCapture = NewObject<USceneCaptureComponent2D>(ChaseCamera);
        PreviewCapture->SetupAttachment(ChaseCamera->GetRootComponent());
        PreviewCapture->CaptureSource = SCS_FinalColorLDR;
        PreviewCapture->TextureTarget = PreviewTarget;
        PreviewCapture->bCaptureEveryFrame = false;
        PreviewCapture->bCaptureOnMovement = false;
        PreviewCapture->RegisterComponent();
    }
    bOnboardView = FParse::Param(FCommandLine::Get(), TEXT("BlazeOnboard"));
    bSaveCaptures = FParse::Param(FCommandLine::Get(), TEXT("BlazeCapture"));
    FParse::Value(FCommandLine::Get(), TEXT("BlazeOutput="), OutputDirectory);
    if (OutputDirectory.IsEmpty()) OutputDirectory = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("BlazeCaptures"));

    Receiver = FUdpSocketBuilder(TEXT("Blaze Unreal pose receiver"))
        .AsNonBlocking().BoundToEndpoint(FIPv4Endpoint(FIPv4Address(127, 0, 0, 1), Port))
        .WithReceiveBufferSize(262144);
    if (!Receiver)
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Could not bind 127.0.0.1:%u."), Port);
    }
    else
    {
        UE_LOG(LogBlazeRenderer, Display, TEXT("Waiting for the Blaze project %s on 127.0.0.1:%u."), *ProjectId, Port);
    }
    if (bControlRequired) StartControl(*Model);
}

// The level's tag names the solid shapes and the ground heights it was made with.
bool ABlazeRenderGameMode::MatchesValley(const ULevel& Level, const FJsonObject& Model)
{
    BlazeControl::FViewerConfig Config;
    FBlazeControlClient::DescribeColliders(Model, Config);
    const FJsonObject* Flight = ObjectField(Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    const FJsonObject* Terrain = Environment ? ObjectField(*Environment, TEXT("terrain")) : nullptr;
    const TArray<TSharedPtr<FJsonValue>>* Heights = nullptr;
    if (!Terrain || !Terrain->TryGetArrayField(TEXT("heightsM"), Heights) || !Heights) return false;
    // Order matters, so two valleys with the same heights in other places differ.
    uint32 Sum = 0;
    for (const TSharedPtr<FJsonValue>& Value : *Heights)
    {
        double Metres = 0.0;
        if (!Value.IsValid() || !Value->TryGetNumber(Metres)) return false;
        Sum = Sum * 31 + static_cast<uint32>(FMath::FloorToInt32(Metres * 100.0 + 0.5));
    }
    const FName Expected(*FString::Printf(TEXT("BlazePineValley_%s_%u"), UTF8_TO_TCHAR(Config.CollidersDigest.c_str()), Sum));
    for (const AActor* Actor : Level.Actors)
        if (IsValid(Actor) && Actor->ActorHasTag(Expected)) return true;
    return false;
}

// Flat ground, the solid shapes the level was made with, and a body for everything that moves.
bool ABlazeRenderGameMode::LoadTown(ULevel& Level, const FJsonObject& Model)
{
    BlazeControl::FViewerConfig Config;
    FBlazeControlClient::DescribeColliders(Model, Config);
    const FJsonObject* Flight = ObjectField(Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    if (!Environment || !ObjectField(*Environment, TEXT("ground")) || Environment->HasField(TEXT("terrain"))) return false;
    const FName Expected(*(FString(TEXT("BlazeOldTown_")) + UTF8_TO_TCHAR(Config.CollidersDigest.c_str())));
    bool bFound = false;
    for (const AActor* Actor : Level.Actors) bFound = bFound || (IsValid(Actor) && Actor->ActorHasTag(Expected));
    if (!bFound || !CampusTraffic.Load(Level, *Environment)) return false;
    MoveCampus(0.0);
    return true;
}

// The tag attests to the collision source used by the cook, not a survey of
// the visible surfaces. Keep the authored-level warning and no collision overlay.
bool ABlazeRenderGameMode::LoadCampus(ULevel* LoadedCampus, const FJsonObject& Model)
{
    BlazeControl::FViewerConfig Config;
    FBlazeControlClient::DescribeColliders(Model, Config);
    const bool bV9 = WorldId == TEXT("alamein-v9");
    if ((!bV9 && Config.ObstacleCount != 1240) || Config.CollidersDigest.size() != 40) return false;
    const TCHAR* Prefix = bV9 ? TEXT("BlazeCampusV9_") : TEXT("BlazeCampusV8_");
    const FString Expected = FString(Prefix) + UTF8_TO_TCHAR(Config.CollidersDigest.c_str());
    int32 Sources = 0;
    AActor* Coach = nullptr;
    for (AActor* Actor : LoadedCampus->Actors)
    {
        if (!IsValid(Actor)) continue;
        for (const FName& Tag : Actor->Tags)
        {
            const FString Name = Tag.ToString();
            if (Name.StartsWith(Prefix))
            {
                if (Name != Expected) return false;
                ++Sources;
            }
        }
        if (Actor->ActorHasTag(TEXT("BlazeCoach1237")))
        {
            if (Coach) return false;
            Coach = Actor;
        }
    }
    if (Sources != 1 || (!bV9 && (!Coach || !Coach->GetRootComponent()))) return false;

    const FJsonObject* Flight = ObjectField(Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    if (!Environment || !ObjectField(*Environment, TEXT("ground")) || Environment->HasField(TEXT("terrain"))) return false;
    if (bV9)
    {
        if (!CampusTraffic.Load(*LoadedCampus, *Environment)) return false;
        bool bEffects = false, bNight = false;
        if (const FJsonObject* Visual = ObjectField(Model, TEXT("visualization")))
        {
            Visual->TryGetBoolField(TEXT("campusEffects"), bEffects);
            Visual->TryGetBoolField(TEXT("campusNight"), bNight);
        }
        CampusTraffic.ShowEffects(*LoadedCampus, bEffects, bNight);
        MoveCampus(0.0);
        return true;
    }
    if (!Environment->HasField(TEXT("movers"))) return true;

    // Only the known local preset is supported. Reject a partial or different
    // actor list instead of displaying a stationary coach in a dynamic flight.
    const TArray<TSharedPtr<FJsonValue>>* Actors = nullptr;
    if (!Environment->TryGetArrayField(TEXT("movers"), Actors) || !Actors || Actors->Num() != 3) return false;
    FString ReplacedId;
    for (const auto& Item : *Actors)
    {
        const auto Mover = Item->AsObject();
        const TArray<TSharedPtr<FJsonValue>>* Path = nullptr;
        bool bLoop = false;
        FString Id, Shape;
        if (!Mover || !Mover->TryGetStringField(TEXT("id"), Id) || !Mover->TryGetStringField(TEXT("type"), Shape)
            || !Mover->TryGetBoolField(TEXT("loop"), bLoop) || !bLoop
            || !Mover->TryGetArrayField(TEXT("path"), Path) || !Path || Path->Num() < 2 || Path->Num() > 256) return false;
        const int32 Slot = Id == TEXT("moving-bus") ? 0 : Id == TEXT("walker-1") ? 1 : Id == TEXT("walker-2") ? 2 : -1;
        if (Slot == -1 || !CampusPaths[Slot].empty() || Shape != (Slot == 0 ? TEXT("box") : TEXT("cylinder"))) return false;
        if (Slot == 0)
        {
            const TArray<TSharedPtr<FJsonValue>>* Replaced = nullptr;
            if (!Mover->TryGetArrayField(TEXT("replaces"), Replaced) || !Replaced || Replaced->Num() != 1
                || !(*Replaced)[0] || (*Replaced)[0]->Type != EJson::String) return false;
            ReplacedId = (*Replaced)[0]->AsString();
            if (ReplacedId.IsEmpty()) return false;
        }
        else if (Mover->HasField(TEXT("replaces"))) return false;
        for (const auto& Value : *Path)
        {
            const auto Point = Value->AsObject();
            BlazeCampus::FPoint Sample;
            FVector Position;
            if (!Point || !Point->TryGetNumberField(TEXT("timeMs"), Sample.TimeMs)
                || !Point->TryGetNumberField(TEXT("yawRad"), Sample.YawRad)
                || !VectorField(*Point, TEXT("positionM"), Position)) return false;
            Sample.PositionM = {Position.X, Position.Y, Position.Z};
            CampusPaths[Slot].push_back(Sample);
        }
        if (!BlazeCampus::ValidLoop(CampusPaths[Slot])) return false;
    }
    const auto& Parked = CampusPaths[0].front();
    const auto& P = Parked.PositionM;
    const FRotator Heading(0, -FMath::RadiansToDegrees(Parked.YawRad), 0);
    if (FVector::Distance(Coach->GetActorLocation(), ToUnrealPosition(FVector(P[0], P[1], P[2]))) > 2.0
        || !Coach->GetActorRotation().Equals(Heading, 0.1)) return false;
    // IDs are deliberately absent from the collider digest. Confirm the path
    // replaces the collider at this coach's pivot before reusing its mesh.
    const TArray<TSharedPtr<FJsonValue>>* Obstacles = nullptr;
    if (!Environment->TryGetArrayField(TEXT("obstacles"), Obstacles) || !Obstacles) return false;
    bool bFound = false;
    for (const auto& Value : *Obstacles)
    {
        const auto Obstacle = Value->AsObject();
        FString Id;
        if (!Obstacle || !Obstacle->TryGetStringField(TEXT("id"), Id) || Id != ReplacedId) continue;
        FVector Center;
        if (bFound || !VectorField(*Obstacle, TEXT("center"), Center)
            || FVector::Distance(ToUnrealPosition(Center), Coach->GetActorLocation()) > 2.0) return false;
        bFound = true;
    }
    if (!bFound) return false;
    Coach->GetRootComponent()->SetMobility(EComponentMobility::Movable);
    CampusActors.Add(Coach);

    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    if (!Sphere) return false;
    for (int32 N = 1; N <= 2; ++N)
    {
        AActor* Person = GetWorld()->SpawnActor<AActor>();
        MakeRoot(Person);
        CampusActors.Add(Person);
        const FLinearColor Shirt = N == 1 ? FLinearColor(0.72f, 0.22f, 0.05f) : FLinearColor(0.03f, 0.31f, 0.54f);
        const FLinearColor Jeans(0.028f, 0.044f, 0.083f);
        AddMesh(Person, Sphere, FVector(0, 0, 77), FQuat::Identity, FVector(22, 20, 26), FLinearColor(0.49f, 0.28f, 0.17f));
        AddMesh(Person, Sphere, FVector(-2, 0, 83), FQuat::Identity, FVector(22, 21, 15), FLinearColor(0.03f, 0.02f, 0.01f));
        AddMesh(Person, Cylinder, FVector(0, 0, 33), FQuat::Identity, FVector(24, 39, 65), Shirt);
        AddMesh(Person, Cylinder, FVector(0, 0, -1), FQuat::Identity, FVector(24, 34, 15), Jeans);
        for (int32 Side = 0; Side < 2; ++Side)
        {
            WalkerLimbs.Add(AddMesh(Person, Cylinder, FVector::ZeroVector, FQuat::Identity, FVector(14, 14, 86), Jeans));
            WalkerLimbs.Add(AddMesh(Person, Cylinder, FVector::ZeroVector, FQuat::Identity, FVector(11, 11, 62), Shirt));
        }
    }
    MoveCampus(0.0);
    return true;
}

void ABlazeRenderGameMode::MoveCampus(double TimeS)
{
    CampusTraffic.Move(TimeS);
    for (int32 Index = 0; Index < CampusActors.Num(); ++Index)
    {
        const auto Pose = BlazeCampus::Sample(CampusPaths[Index], TimeS, Index != 0);
        const auto& P = Pose.PositionM;
        const FRotator Rotation(0, -FMath::RadiansToDegrees(Pose.YawRad), 0);
        CampusActors[Index]->SetActorLocationAndRotation(ToUnrealPosition(FVector(P[0], P[1], P[2])), Rotation);
        if (Index == 0) continue;
        const double Swing = 18.0 * FMath::Sin(Pose.TimeMs * 0.005236);
        for (int32 Limb = 0; Limb < 4; ++Limb)
        {
            const double Side = Limb < 2 ? -1.0 : 1.0;
            const bool bArm = Limb % 2 != 0;
            const FVector Joint(0, Side * (bArm ? 20.0 : 9.0), bArm ? 60.0 : -4.0);
            const FRotator Tilt(Swing * Side * (bArm ? -0.8 : 1.0), 0, 0);
            WalkerLimbs[(Index - 1) * 4 + Limb]->SetRelativeLocationAndRotation(
                Joint + Tilt.RotateVector(FVector(0, 0, bArm ? -31.0 : -43.0)), Tilt);
        }
    }
}

void ABlazeRenderGameMode::StartControl(const FJsonObject& Model)
{
    uint16 ControlPort = 0;
    BlazeControl::FViewerConfig Config;
    if (!FBlazeControlClient::ParseCommandLine(FCommandLine::Get(), ControlPort, Config.Token)) return;
    Config.ProjectId = TCHAR_TO_UTF8(*ProjectId);
    Config.WorldId = TCHAR_TO_UTF8(*WorldId);
    Config.Level = TCHAR_TO_UTF8(*LoadedLevel);
    Config.bPlacementMeasured = bPlacementMeasured;
    Config.PlacementErrorCm = MaxPlacementErrorCm;
    Config.bSharedVideo = VideoMode == EVideoMode::Shared;
    FBlazeControlClient::DescribeColliders(Model, Config);
    Control = MakeUnique<FBlazeControlClient>(ControlPort, MoveTemp(Config));
}

void ABlazeRenderGameMode::PollControl()
{
    Control->Poll(FPlatformTime::Seconds(),
        [this](const FString& Session)
        {
            SessionId = Session;
            LastStep = -1;
            LastCaptureTime = -1.0;
            LastLidar = nullptr;
            MoveCampus(0.0);
        },
        [this](const BlazeControl::FInbound& Snapshot)
        {
            const std::array<double, 4>& Q = Snapshot.Quaternion;
            FQuat Rotation(-Q[0], Q[1], -Q[2], Q[3]);
            Rotation.Normalize();
            LastStep = Snapshot.Step;
            FollowCamera.Snap();
            PoseReceivedS = FPlatformTime::Seconds();
            MoveCampus(Snapshot.TimeS);
            Aircraft->SetActorLocationAndRotation(
                ToUnrealPosition(FVector(Snapshot.PositionM[0], Snapshot.PositionM[1], Snapshot.PositionM[2])), Rotation);
        },
        [this](const BlazeControl::FInbound& Message) { ReceiveVideo(Message); });
}

void ABlazeRenderGameMode::ReadVideoOptions()
{
    FString Mode, Size;
    if (!FParse::Value(FCommandLine::Get(), TEXT("BlazeVideo="), Mode)) return;
    if (Mode == TEXT("shared")) VideoMode = EVideoMode::Shared;
    else if (Mode == TEXT("jpeg")) VideoMode = EVideoMode::Jpeg;
    else
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("-BlazeVideo must be shared or jpeg. It is ignored."));
        return;
    }
    FString X, Y;
    if (FParse::Value(FCommandLine::Get(), TEXT("BlazeVideoSize="), Size))
    {
        const FIntPoint Asked = Size.Split(TEXT("x"), &X, &Y) ? FIntPoint(FCString::Atoi(*X), FCString::Atoi(*Y)) : FIntPoint::ZeroValue;
        if (Asked.X >= 320 && Asked.X <= 3840 && Asked.Y >= 180 && Asked.Y <= 2160) VideoSize = Asked;
        else UE_LOG(LogBlazeRenderer, Error, TEXT("-BlazeVideoSize must be from 320x180 to 3840x2160. 1920x1080 is used."));
    }
    FParse::Value(FCommandLine::Get(), TEXT("BlazeVideoBuffers="), VideoBuffers);
    VideoBuffers = FMath::Clamp(VideoBuffers, 2, FBlazeVideoStream::MaxBuffers);
    // At 1080p Unreal draws at a lower resolution and scales up, unless the desktop asks for a share of its own.
    float Percent = 0;
    if (FParse::Value(FCommandLine::Get(), TEXT("BlazeVideoScale="), Percent))
    {
        if (IConsoleVariable* Scale = IConsoleManager::Get().FindConsoleVariable(TEXT("r.ScreenPercentage")))
            Scale->Set(FMath::Clamp(Percent, 33.0f, 100.0f));
    }
    FSystemResolution::RequestResolutionChange(VideoSize.X, VideoSize.Y, EWindowMode::Windowed);
    if (VideoMode != EVideoMode::Shared) return;
    // More pictures than the desktop shows would only take GPU time from it.
    float Rate = 60;
    FParse::Value(FCommandLine::Get(), TEXT("BlazeVideoFps="), Rate);
    if (GEngine) GEngine->SetMaxFPS(FMath::Clamp(Rate, 10.0f, 240.0f));
}

void ABlazeRenderGameMode::ReceiveVideo(const BlazeControl::FInbound& Message)
{
    if (Message.Type == BlazeControl::EInbound::VideoRelease)
    {
        if (Video) Video->Release(Message);
        return;
    }
    StopVideo();
    if (Message.Type == BlazeControl::EInbound::VideoStop)
    {
        VideoFallback("stopped", FString(UTF8_TO_TCHAR(Message.Reason.c_str())).Left(200));
        return;
    }
    BlazeControl::FOutbound Reply;
    Reply.Type = BlazeControl::EOutbound::VideoReady;
    FBlazeVideoStream::DescribeGpu(Reply.VideoReady);
    if (Message.VendorId != Reply.VideoReady.VendorId || Message.DeviceId != Reply.VideoReady.DeviceId)
    {
        VideoFallback("gpu-mismatch", FString::Printf(
            TEXT("Unreal draws on %s (%04x:%04x) and the desktop on %04x:%04x. Shared pictures need the same GPU."),
            UTF8_TO_TCHAR(Reply.VideoReady.GpuName.c_str()), static_cast<uint32>(Reply.VideoReady.VendorId),
            static_cast<uint32>(Reply.VideoReady.DeviceId), static_cast<uint32>(Message.VendorId), static_cast<uint32>(Message.DeviceId)));
        return;
    }
    const uint32 Process = Control->PeerProcessId();
    if (Process == 0)
    {
        VideoFallback("unavailable", TEXT("the desktop process was not found"));
        return;
    }
    // Stopped before Control goes away.
    FBlazeControlClient* Client = Control.Get();
    Video = MakeShared<FBlazeVideoStream, ESPMode::ThreadSafe>(VideoSize, VideoBuffers,
        [Client](const BlazeControl::FVideoFrame& Frame)
        {
            BlazeControl::FOutbound Picture;
            Picture.Type = BlazeControl::EOutbound::VideoFrame;
            Picture.VideoFrame = Frame;
            return Client->SendVideo(Picture);
        },
        [Client] { return Client->TakeReleases(); });
    FString Reason;
    VideoConnection = Control->ActiveConnection();
    // The first frame is copied on a later tick, so videoReady always goes out first.
    if (!Video->Start(++VideoStreams, Process, Reply.VideoReady, Reason))
    {
        Video.Reset();
        VideoFallback("unavailable", Reason);
        return;
    }
    FPlatformProcess::CloseProc(Desktop);
    Desktop = FPlatformProcess::OpenProcess(Process);
    if (!Control->SendVideo(Reply)) StopVideo();
}

void ABlazeRenderGameMode::VideoFallback(const char* Code, const FString& Reason)
{
    BlazeControl::FOutbound Message;
    Message.Type = BlazeControl::EOutbound::VideoFallback;
    Message.bAccepted = bPreviewMainView;
    Message.Code = Code;
    Message.Reason = TCHAR_TO_UTF8(*Reason);
    Control->SendVideo(Message);
    UE_LOG(LogBlazeRenderer, Warning, TEXT("Shared pictures are off (%s): %s. %s"), UTF8_TO_TCHAR(Code), *Reason,
        bPreviewMainView ? TEXT("JPEG pictures are used.") : TEXT("There is no -BlazePreview path for JPEG pictures."));
}

void ABlazeRenderGameMode::StopVideo()
{
    if (!Video) return;
    Video->Close();
    Video.Reset();
}

void ABlazeRenderGameMode::WatchVideo()
{
    if (Desktop.IsValid() && !FPlatformProcess::IsProcRunning(Desktop))
    {
        // An unseen viewer would keep the GPU and the pose port, and the next one could not start.
        UE_LOG(LogBlazeRenderer, Display, TEXT("The desktop has ended, so the viewer ends too."));
        StopVideo();
        FPlatformProcess::CloseProc(Desktop);
        FPlatformMisc::RequestExit(false);
    }
    else if (Video && Control->ActiveConnection() != VideoConnection) StopVideo();
}

// Reads the pose back from the registered component, so that a wrong reflection, scale or parent shows up.
void ABlazeRenderGameMode::MeasurePlacement(const UStaticMeshComponent* Component, bool bCylinder,
    const FJsonObject& Obstacle, FVector CenterM, FVector HalfM)
{
    double Q[4];
    if (!bControlRequired || !Numbers(Obstacle, TEXT("quaternion"), MakeArrayView(Q))) return;
    BlazeControl::FPlacement Expected;
    Expected.bCylinder = bCylinder;
    Expected.Center = {CenterM.X, CenterM.Y, CenterM.Z};
    Expected.Quaternion = {Q[0], Q[1], Q[2], Q[3]};
    Expected.Half = {HalfM.X, HalfM.Y, HalfM.Z};

    const FTransform& Placed = Component->GetComponentTransform();
    const FBox Local = Component->GetStaticMesh()->GetBoundingBox();
    const FVector Center = Placed.TransformPosition(Local.GetCenter());
    const FVector Half = Local.GetExtent() * Placed.GetScale3D();
    const FQuat Rotation = Placed.GetRotation();
    const double ErrorCm = BlazeControl::PlacementErrorCm(Expected, BlazeControl::PlacementFromUnreal(bCylinder,
        {Center.X, Center.Y, Center.Z}, {Rotation.X, Rotation.Y, Rotation.Z, Rotation.W}, {Half.X, Half.Y, Half.Z}));
    if (ErrorCm > BlazeControl::MaxPlacementErrorCm && MaxPlacementErrorCm <= BlazeControl::MaxPlacementErrorCm)
    {
        FString Id;
        Obstacle.TryGetStringField(TEXT("id"), Id);
        UE_LOG(LogBlazeRenderer, Error, TEXT("Obstacle %s is %.3f cm away from the model."), *Id, ErrorCm);
    }
    MaxPlacementErrorCm = FMath::Max(MaxPlacementErrorCm, ErrorCm);
    bPlacementMeasured = true;
}

bool ABlazeRenderGameMode::CreateTerrain(const FJsonObject& Terrain, FLinearColor Color)
{
    // Match the terrain importer and Rapier: cell-centred samples, north row first,
    // and the southwest-to-northeast diagonal in every cell.
    constexpr int32 MaxSamples = 512 * 512;
    double RowsValue, ColumnsValue, CellSize, Corner[2];
    const TArray<TSharedPtr<FJsonValue>>* Heights = nullptr;
    if (!Terrain.TryGetNumberField(TEXT("rows"), RowsValue) || !Terrain.TryGetNumberField(TEXT("columns"), ColumnsValue)
        || !(RowsValue >= 2 && RowsValue <= MaxSamples / 2 && ColumnsValue >= 2 && ColumnsValue <= MaxSamples / 2)
        || FMath::FloorToDouble(RowsValue) != RowsValue || FMath::FloorToDouble(ColumnsValue) != ColumnsValue
        || RowsValue * ColumnsValue > MaxSamples
        || !Terrain.TryGetNumberField(TEXT("cellSizeM"), CellSize) || !FMath::IsFinite(CellSize) || CellSize <= 0
        || !Numbers(Terrain, TEXT("cornerM"), MakeArrayView(Corner))
        || !Terrain.TryGetArrayField(TEXT("heightsM"), Heights) || !Heights
        || Heights->Num() != RowsValue * ColumnsValue)
    {
        return false;
    }

    const int32 Rows = static_cast<int32>(RowsValue);
    const int32 Columns = static_cast<int32>(ColumnsValue);
    const double West = Corner[0] + CellSize / 2;
    const double South = Corner[1] + CellSize / 2;
    const double East = West + (Columns - 1) * CellSize;
    const double North = South + (Rows - 1) * CellSize;
    if (!FMath::IsFinite(East) || !FMath::IsFinite(North) || East <= West || North <= South) return false;
    const FVector Origin = ToUnrealPosition(FVector(West, North, 0));
    if (Origin.ContainsNaN()) return false;

    TArray<FVector> Vertices;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;
    TArray<int32> Triangles;
    Vertices.Reserve(Heights->Num());
    Normals.SetNumZeroed(Heights->Num());
    UVs.Reserve(Heights->Num());
    Triangles.Reserve((Rows - 1) * (Columns - 1) * 6);
    for (int32 Row = 0; Row < Rows; ++Row)
    {
        for (int32 Column = 0; Column < Columns; ++Column)
        {
            const auto& Sample = (*Heights)[Row * Columns + Column];
            double Altitude;
            if (!Sample || Sample->Type != EJson::Number || !Sample->TryGetNumber(Altitude)) return false;
            const FVector Vertex(Column * CellSize * 100, Row * CellSize * 100, Altitude * 100);
            if (Vertex.ContainsNaN() || Vertex.GetAbsMax() > TNumericLimits<float>::Max()) return false;
            Vertices.Add(Vertex);
            UVs.Emplace(Column * CellSize, Row * CellSize);
        }
    }

    const auto Face = [&](int32 A, int32 B, int32 C)
    {
        Triangles.Add(A);
        Triangles.Add(B);
        Triangles.Add(C);
        const FVector Normal = FVector::CrossProduct(Vertices[C] - Vertices[A], Vertices[B] - Vertices[A]).GetSafeNormal();
        Normals[A] += Normal;
        Normals[B] += Normal;
        Normals[C] += Normal;
    };
    for (int32 Row = 0; Row < Rows - 1; ++Row)
    {
        for (int32 Column = 0; Column < Columns - 1; ++Column)
        {
            const int32 NW = Row * Columns + Column;
            const int32 NE = NW + 1;
            const int32 SW = NW + Columns;
            const int32 SE = SW + 1;
            Face(NW, SW, NE);
            Face(SW, SE, NE);
        }
    }
    for (FVector& Normal : Normals) Normal.Normalize();

    auto* Mesh = NewObject<UProceduralMeshComponent>(Scene);
    Mesh->SetupAttachment(Scene->GetRootComponent());
    Mesh->SetRelativeLocation(Origin);
    Mesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Mesh->CreateMeshSection_LinearColor(0, Vertices, Triangles, Normals, UVs, {}, {}, false);
    Mesh->RegisterComponent();
    if (SurfaceMaterial) Mesh->SetMaterial(0, SurfaceMaterial);
    else if (ShapeMaterial)
    {
        auto* Material = Mesh->CreateDynamicMaterialInstance(0, ShapeMaterial);
        if (Material) Material->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return true;
}

bool ABlazeRenderGameMode::DrawHull(const FJsonObject& Obstacle, FVector Center, FQuat Rotation, FLinearColor Color)
{
    const TArray<TSharedPtr<FJsonValue>>* Points = nullptr;
    if (!Obstacle.TryGetArrayField(TEXT("points"), Points) || !Points || Points->Num() < 4 || Points->Num() > 250000)
        return false;

    TArray<FVector> Vertices;
    Vertices.Reserve(Points->Num());
    for (const auto& Point : *Points)
    {
        const TArray<TSharedPtr<FJsonValue>>* Coordinates = nullptr;
        double XYZ[3];
        if (!Point || !Point->TryGetArray(Coordinates) || !Coordinates || Coordinates->Num() != 3) return false;
        for (int32 Axis = 0; Axis < 3; ++Axis)
        {
            if (!(*Coordinates)[Axis] || !(*Coordinates)[Axis]->TryGetNumber(XYZ[Axis]) || !FMath::IsFinite(XYZ[Axis]))
                return false;
        }
        const FVector Vertex = ToUnrealPosition(FVector(XYZ[0], XYZ[1], XYZ[2]));
        if (Vertex.ContainsNaN() || Vertex.GetAbsMax() > TNumericLimits<float>::Max()) return false;
        Vertices.Add(Vertex);
    }

    UE::Geometry::FConvexHull3d Hull;
    if (!Hull.Solve(Vertices.Num(), [&Vertices](int32 Index) { return Vertices[Index]; })) return false;
    TArray<FVector> Surface, Normals;
    TArray<int32> Indices;
    for (const auto& Triangle : Hull.GetTriangles())
    {
        const FVector A = Vertices[Triangle.A], B = Vertices[Triangle.B], C = Vertices[Triangle.C];
        const FVector Normal = FVector::CrossProduct(B - A, C - A).GetSafeNormal();
        const int32 First = Surface.Num();
        Surface.Append({ A, C, B });
        Normals.Append({ Normal, Normal, Normal });
        Indices.Append({ First, First + 1, First + 2 });
    }
    auto* Mesh = NewObject<UProceduralMeshComponent>(Scene);
    Mesh->SetupAttachment(Scene->GetRootComponent());
    Mesh->SetRelativeLocationAndRotation(Center, Rotation);
    Mesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Mesh->CreateMeshSection_LinearColor(0, Surface, Indices, Normals, {}, {}, {}, false);
    Mesh->RegisterComponent();
    if (ShapeMaterial)
    {
        auto* Material = Mesh->CreateDynamicMaterialInstance(0, ShapeMaterial);
        if (Material) Material->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return true;
}

bool ABlazeRenderGameMode::LoadWorld(const TSharedPtr<FJsonObject>& Model)
{
    const FJsonObject* Flight = ObjectField(*Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    const FJsonObject* Visual = ObjectField(*Model, TEXT("visualization"));
    const FJsonObject* ObstacleColors = Visual ? ObjectField(*Visual, TEXT("obstacleColors")) : nullptr;
    const TArray<TSharedPtr<FJsonValue>>* Obstacles = nullptr;
    // V8 exports 1,240 shapes and V9 6,018.
    const bool bCampus = IsCampus(WorldId);
    const int32 MaxObstacles = IsTagged(WorldId) ? 8192 : 50;
    if (!Environment || !Environment->TryGetArrayField(TEXT("obstacles"), Obstacles) || !Obstacles
        || Obstacles->Num() > MaxObstacles || (bCampus && Obstacles->IsEmpty()))
    {
        return false;
    }

    const FJsonObject* Terrain = ObjectField(*Environment, TEXT("terrain"));
    const FLinearColor GroundColor = ColorField(Visual, TEXT("groundColor"), FLinearColor(0.38, 0.40, 0.42));
    if (Terrain)
    {
        if (ObjectField(*Environment, TEXT("ground")) || !CreateTerrain(*Terrain, GroundColor)) return false;
    }
    else if (ObjectField(*Environment, TEXT("ground")))
    {
        // Ground top stays at Z = 0. The engineering entrance is 429 m east of the V8 origin.
        const double GroundSizeCm = bCampus ? 160000.0 : 26000.0;
        AddBox(Scene, FVector(0, 0, -20), FQuat::Identity, FVector(GroundSizeCm, GroundSizeCm, 40), GroundColor);
    }
    const bool bForest = WorldId == TEXT("forest");
    UStaticMesh* Cone = bForest ? LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cone.Cone")) : nullptr;
    UStaticMesh* Rock = bForest ? LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")) : nullptr;
    if (Cone && !Terrain)
    {
        AExponentialHeightFog* Fog = GetWorld()->SpawnActor<AExponentialHeightFog>();
        Fog->GetComponent()->SetFogDensity(0.015f);
        Fog->GetComponent()->SetFogInscatteringColor(FLinearColor(0.42, 0.52, 0.48));
        FRandomStream Random(3481);
        for (int32 Shade = 0; Shade < 3; ++Shade)
        {
            auto* Grass = NewObject<UInstancedStaticMeshComponent>(Scene);
            Grass->SetupAttachment(Scene->GetRootComponent());
            Grass->SetStaticMesh(Cone);
            Grass->SetCollisionEnabled(ECollisionEnabled::NoCollision);
            Grass->SetCastShadow(false);
            Grass->RegisterComponent();
            if (ShapeMaterial)
            {
                auto* Material = Grass->CreateDynamicMaterialInstance(0, ShapeMaterial);
                if (Material) Material->SetVectorParameterValue(TEXT("Color"),
                    FLinearColor(0.11 + Shade * 0.034, 0.17 + Shade * 0.03, 0.045));
            }
            TArray<FTransform> Blades;
            for (int32 Blade = 0; Blade < 2500; ++Blade)
            {
                const float X = Random.FRandRange(-5200, 5200);
                const float Y = Random.FRandRange(-3600, 3600);
                if (FMath::Abs(Y) < 265 || (FMath::Abs(X) < 680 && FMath::Abs(Y) < 630)) continue;
                const float BladeHeight = Random.FRandRange(12, 47);
                Blades.Emplace(FRotator(Random.FRandRange(-28, 28), Random.FRandRange(0, 360), 0),
                    FVector(X, Y, BladeHeight * 0.3), FVector(0.16, 0.028, BladeHeight / 100));
            }
            Grass->AddInstances(Blades, false);
        }
    }
    for (const TSharedPtr<FJsonValue>& Value : *Obstacles)
    {
        const TSharedPtr<FJsonObject> Obstacle = Value->AsObject();
        FVector Center, Half;
        FQuat Rotation;
        FString Shape = TEXT("box"), Id;
        if (!Obstacle || !VectorField(*Obstacle, TEXT("center"), Center) || !RotationField(*Obstacle, Rotation))
        {
            return false;
        }
        Obstacle->TryGetStringField(TEXT("type"), Shape);
        Obstacle->TryGetStringField(TEXT("id"), Id);
        const FLinearColor Color = ColorField(ObstacleColors, Id, FLinearColor(0.3, 0.36, 0.39));
        if (Shape == TEXT("box") && VectorField(*Obstacle, TEXT("halfExtents"), Half) && Half.GetMin() > 0)
        {
            if (WorldId == TEXT("warehouse") && Id.StartsWith(TEXT("rack-")))
                DetailWarehouseRack(ToUnrealPosition(Center), Half * 100.0, Rotation);
            else if (WorldId == TEXT("city-street") && Id.StartsWith(TEXT("building-")))
                DetailCityBuilding(ToUnrealPosition(Center), Half * 100.0, Rotation, Color);
            else if (Rock && Id.StartsWith(TEXT("boulder-")))
                AddMesh(Scene, Rock, ToUnrealPosition(Center), Rotation, Half * 200.0, Color);
            else
            {
                const auto* Box = AddBox(Scene, ToUnrealPosition(Center), Rotation, Half * 200.0, Color);
                MeasurePlacement(Box, false, *Obstacle, Center, Half);
            }
        }
        else if (Shape == TEXT("cylinder"))
        {
            double Radius = 0.0, HeightMetres = 0.0;
            if (!Obstacle->TryGetNumberField(TEXT("radius"), Radius) || !Obstacle->TryGetNumberField(TEXT("height"), HeightMetres)
                || Radius <= 0.0 || HeightMetres <= 0.0) return false;
            if (Cone && Id.StartsWith(TEXT("tree-crown-")))
            {
                const FVector Crown = ToUnrealPosition(Center);
                for (int32 Layer = 0; Layer < 4; ++Layer)
                {
                    const double Diameter = Radius * 200 * (0.97 - Layer * 0.16);
                    const FVector Position = Crown + FVector(0, 0, HeightMetres * 100 * (Layer * 0.2 - 0.24));
                    AddMesh(Scene, Cone, Position, Rotation, FVector(Diameter, Diameter, HeightMetres * 48),
                        Color * (0.61 + Layer * 0.11));
                }
            }
            else
            {
                const auto* Column = AddMesh(Scene, Cylinder, ToUnrealPosition(Center), Rotation,
                    FVector(Radius * 200, Radius * 200, HeightMetres * 100), Color);
                MeasurePlacement(Column, true, *Obstacle, Center, FVector(Radius, Radius, HeightMetres / 2));
            }
        }
        else if (Shape != TEXT("hull") || !DrawHull(*Obstacle, ToUnrealPosition(Center), Rotation, Color))
            return false;
    }
    const TArray<TSharedPtr<FJsonValue>>* Markings = nullptr;
    if (!Terrain && Visual && Visual->TryGetArrayField(TEXT("markings"), Markings) && Markings && Markings->Num() <= 250)
    {
        for (int32 Index = 0; Index < Markings->Num(); ++Index)
        {
            const TSharedPtr<FJsonObject> Mark = (*Markings)[Index]->AsObject();
            double Center[2], Size[2];
            if (!Mark || !Numbers(*Mark, TEXT("center"), MakeArrayView(Center))
                || !Numbers(*Mark, TEXT("size"), MakeArrayView(Size)) || Size[0] <= 0 || Size[1] <= 0) continue;
            auto* Surface = AddBox(Scene, FVector(Center[0] * 100, -Center[1] * 100, 0.1 + Index * 0.02),
                FQuat::Identity, FVector(Size[0] * 100, Size[1] * 100, 0.2),
                ColorField(Mark.Get(), TEXT("color"), FLinearColor::White));
            FString MarkId;
            Mark->TryGetStringField(TEXT("id"), MarkId);
            if (SurfaceMaterial && (MarkId == TEXT("warehouse-floor") || MarkId == TEXT("warehouse-aisle")
                || MarkId == TEXT("street-main") || MarkId == TEXT("street-cross")))
            {
                Surface->SetMaterial(0, SurfaceMaterial);
            }
        }
    }
    return true;
}

void ABlazeRenderGameMode::DetailWarehouseRack(FVector Center, FVector Half, FQuat Rotation)
{
    const auto RackBox = [&](FVector Offset, FVector Size, FLinearColor Color)
    {
        AddBox(Scene, Center + Rotation.RotateVector(Offset), Rotation, Size, Color);
    };
    const FLinearColor Steel(0.038, 0.11, 0.34);
    const FLinearColor Beam(0.72, 0.24, 0.025);
    const FLinearColor Deck(0.18, 0.20, 0.21);
    FRandomStream Random(GetTypeHash(Center));
    for (double SideX : {-1.0, 1.0})
    {
        for (double SideY : {-1.0, 1.0})
        {
            RackBox(FVector(SideX * (Half.X - 5), SideY * (Half.Y - 5), 0),
                FVector(10, 10, Half.Z * 2), Steel);
        }
    }
    for (int32 Tier = 0; Tier < 4; ++Tier)
    {
        const double Shelf = -Half.Z + 24 + Tier * (Half.Z * 0.5 - 8);
        RackBox(FVector(0, 0, Shelf), FVector(Half.X * 2 - 12, Half.Y * 2 - 12, 6), Deck);
        for (double Side : {-1.0, 1.0})
            RackBox(FVector(0, Side * (Half.Y - 5), Shelf), FVector(Half.X * 2, 10, 12), Beam);

        for (int32 Slot = 0; Slot < 5; ++Slot)
        {
            if (Random.FRand() < 0.2f) continue;
            const double CartonX = (Slot - 2) * Half.X * 0.38;
            const double CartonHeight = Random.FRandRange(29, 76);
            const double CartonDepth = Random.FRandRange(40, 95);
            const FVector Crate(CartonX, Random.FRandRange(-25, 25), Shelf + 9 + CartonHeight / 2);
            const FVector Size(Half.X * Random.FRandRange(0.24f, 0.34f), CartonDepth, CartonHeight);
            RackBox(Crate - FVector(0, 0, CartonHeight / 2 + 2), FVector(Size.X + 8, Size.Y + 8, 8),
                FLinearColor(0.19, 0.106, 0.050));
            RackBox(Crate, Size, FLinearColor(0.42, 0.27, 0.13) * Random.FRandRange(0.67f, 1.15f));
            RackBox(Crate + FVector(0, -CartonDepth / 2 - 0.4, 6), FVector(19, 1, 12),
                FLinearColor(0.72, 0.69, 0.55));
        }
    }
}

void ABlazeRenderGameMode::DetailCityBuilding(FVector Center, FVector Half, FQuat Rotation, FLinearColor Color)
{
    AddBox(Scene, Center, Rotation, Half * 2, Color);
    const FLinearColor Trim = Color * 0.76;
    TArray<FTransform> TrimPieces, DarkWindows, LitWindows;
    const int32 Floors = FMath::Max(1, FMath::FloorToInt((Half.Z * 2 - 60) / 305));
    for (int32 Axis = 0; Axis < 2; ++Axis)
    {
        const auto FacadeBox = [&](double Across, double Out, double Up, FVector Size, TArray<FTransform>& Pieces)
        {
            const FVector Offset = Axis == 0 ? FVector(Across, Out, Up) : FVector(Out, Across, Up);
            if (Axis != 0) Swap(Size.X, Size.Y);
            Pieces.Emplace(Rotation, Center + Rotation.RotateVector(Offset), Size / 100.0);
        };
        const double FacadeHalfWidth = Axis == 0 ? Half.X : Half.Y;
        const double Depth = Axis == 0 ? Half.Y : Half.X;
        for (double Side : {-1.0, 1.0})
        {
            const double Face = Side * Depth;
            FacadeBox(0, Face, Half.Z - 24, FVector(FacadeHalfWidth * 2, 21, 42), TrimPieces);
            for (int32 Story = 0; Story < Floors; ++Story)
            {
                const double HeightZ = -Half.Z + 180 + Story * 305;
                FacadeBox(0, Face, HeightZ - 128, FVector(FacadeHalfWidth * 2, 13, 24), TrimPieces);
                for (int32 Bay = -2; Bay <= 2; ++Bay)
                {
                    const double WindowX = Bay * FacadeHalfWidth * 0.34;
                    const bool bLit = (GetTypeHash(Center) + Story * 11 + Bay * 7 + Axis) % 11 == 0;
                    FacadeBox(WindowX, Face + Side * 5, HeightZ, FVector(FacadeHalfWidth * 0.23, 12, 190),
                        bLit ? LitWindows : DarkWindows);
                    FacadeBox(WindowX, Face + Side * 13, HeightZ - 95, FVector(FacadeHalfWidth * 0.27, 19, 10), TrimPieces);
                }
            }
        }
    }
    AddBoxInstances(TrimPieces, Trim);
    AddBoxInstances(DarkWindows, FLinearColor(0.035, 0.061, 0.074));
    AddBoxInstances(LitWindows, FLinearColor(0.41, 0.24, 0.095));
}

bool ABlazeRenderGameMode::CreateAircraftMesh(const FString& Encoded)
{
    TArray<TSharedPtr<FJsonValue>> Sections;
    if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Encoded), Sections)
        || Sections.IsEmpty() || Sections.Num() > 4096) return false;
    auto* Mesh = NewObject<UProceduralMeshComponent>(Aircraft);
    Mesh->SetupAttachment(Aircraft->GetRootComponent());
    Mesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    auto* Opaque = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Blaze/Aircraft/M_ProjectAircraft.M_ProjectAircraft"));
    auto* Translucent = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/Blaze/Aircraft/M_ProjectAircraftTranslucent.M_ProjectAircraftTranslucent"));
    if (!Opaque || !Translucent) return false;
    int32 SectionIndex = 0;
    for (const auto& Section : Sections)
    {
        const auto Object = Section->AsObject();
        if (!Object) return false;
        FString Positions64, Normals64, Indices64;
        TArray<uint8> Positions, Normals, Indices;
        if (!Object->TryGetStringField(TEXT("positions"), Positions64) || !FBase64::Decode(Positions64, Positions)
            || !Object->TryGetStringField(TEXT("normals"), Normals64) || !FBase64::Decode(Normals64, Normals)
            || !Object->TryGetStringField(TEXT("indices"), Indices64) || !FBase64::Decode(Indices64, Indices)
            || Positions.IsEmpty() || Positions.Num() != Normals.Num() || Positions.Num() % 12
            || Indices.IsEmpty() || Indices.Num() % 12) return false;
        TArray<FVector> Vertices, VertexNormals;
        TArray<FVector2D> UVs;
        TArray<int32> Triangles;
        const int32 Count = Positions.Num() / 12;
        Vertices.Reserve(Count);
        VertexNormals.Reserve(Count);
        Triangles.Reserve(Indices.Num() / 4);
        for (int32 Offset = 0; Offset < Positions.Num(); Offset += 12)
        {
            float P[3], N[3];
            FMemory::Memcpy(P, Positions.GetData() + Offset, 12);
            FMemory::Memcpy(N, Normals.GetData() + Offset, 12);
            const FVector Point = ToUnrealPosition(FVector(P[0], P[1], P[2]));
            const FVector Direction(N[0], -N[1], N[2]);
            if (Point.ContainsNaN() || Direction.ContainsNaN()) return false;
            Vertices.Add(Point);
            VertexNormals.Add(Direction);
        }
        for (int32 Offset = 0; Offset < Indices.Num(); Offset += 4)
        {
            uint32 Index;
            FMemory::Memcpy(&Index, Indices.GetData() + Offset, 4);
            if (Index >= static_cast<uint32>(Count)) return false;
            Triangles.Add(static_cast<int32>(Index));
        }
        FString UVs64;
        TArray<uint8> UVBytes;
        if (Object->TryGetStringField(TEXT("uvs"), UVs64))
        {
            if (!FBase64::Decode(UVs64, UVBytes) || UVBytes.Num() != Count * 8) return false;
            UVs.Reserve(Count);
            for (int32 Offset = 0; Offset < UVBytes.Num(); Offset += 8)
            {
                float Pair[2];
                FMemory::Memcpy(Pair, UVBytes.GetData() + Offset, 8);
                if (!FMath::IsFinite(Pair[0]) || !FMath::IsFinite(Pair[1])) return false;
                UVs.Emplace(Pair[0], Pair[1]);
            }
        }
        Mesh->CreateMeshSection_LinearColor(SectionIndex, Vertices, Triangles, VertexNormals, UVs, {}, {}, false);
        double Roughness = 0.6, Metalness = 0.0, Opacity = 1.0;
        Object->TryGetNumberField(TEXT("roughness"), Roughness);
        Object->TryGetNumberField(TEXT("metalness"), Metalness);
        Object->TryGetNumberField(TEXT("opacity"), Opacity);
        auto* Material = Mesh->CreateDynamicMaterialInstance(SectionIndex, Opacity < 1 ? Translucent : Opaque);
        if (!Material) return false;
        Material->SetVectorParameterValue(TEXT("Tint"), ColorField(Object.Get(), TEXT("color"), FLinearColor::White));
        Material->SetScalarParameterValue(TEXT("Roughness"), FMath::Clamp(Roughness, 0.0, 1.0));
        Material->SetScalarParameterValue(TEXT("Metallic"), FMath::Clamp(Metalness, 0.0, 1.0));
        if (Opacity < 1) Material->SetScalarParameterValue(TEXT("Opacity"), FMath::Clamp(Opacity, 0.0, 1.0));
        FString BaseColorPng;
        TArray<uint8> Image;
        if (Object->TryGetStringField(TEXT("texture"), BaseColorPng) && FBase64::Decode(BaseColorPng, Image))
        {
            if (auto* Texture = FImageUtils::ImportBufferAsTexture2D(Image))
            {
                Texture->AddressX = TA_Wrap;
                Texture->AddressY = TA_Wrap;
                Texture->UpdateResource();
                Material->SetTextureParameterValue(TEXT("Albedo"), Texture);
            }
        }
        ++SectionIndex;
    }
    Mesh->RegisterComponent();
    UE_LOG(LogBlazeRenderer, Display, TEXT("Loaded project UAV geometry (%d material sections)."), SectionIndex);
    return true;
}

bool ABlazeRenderGameMode::CreateAircraft(const TSharedPtr<FJsonObject>& Model)
{
    const FJsonObject* Load = ObjectField(*Model, TEXT("vehicleLoad"));
    const FJsonObject* Vehicle = Load ? ObjectField(*Load, TEXT("vehicle")) : nullptr;
    const FJsonObject* Visual = ObjectField(*Model, TEXT("visualization"));
    const FJsonObject* Camera = Visual ? ObjectField(*Visual, TEXT("camera")) : nullptr;
    const TArray<TSharedPtr<FJsonValue>>* Motors = nullptr;
    FVector CameraPosition;
    FQuat CameraRotation;
    double VerticalFov = 0.0;
    if (!Vehicle || !Vehicle->TryGetArrayField(TEXT("motors"), Motors) || !Motors
        || Motors->Num() < 4 || Motors->Num() > 16 || !Camera
        || !VectorField(*Camera, TEXT("positionM"), CameraPosition) || !RotationField(*Camera, CameraRotation)
        || !Camera->TryGetNumberField(TEXT("fovDeg"), VerticalFov) || !(VerticalFov >= 1.0 && VerticalFov <= 160.0))
    {
        return false;
    }

    Aircraft = GetWorld()->SpawnActor<AActor>();
    MakeRoot(Aircraft);
    // Show idle Alamein flights at the Engineering entrance, before the first pose.
    FVector Start;
    const FJsonObject* Flight = ObjectField(*Model, TEXT("flightStart"));
    if (IsTagged(WorldId) && Flight && VectorField(*Flight, TEXT("startPositionM"), Start))
        Aircraft->SetActorLocation(ToUnrealPosition(Start));
    FString AircraftMesh;
    if (Visual && Visual->TryGetStringField(TEXT("aircraftMesh"), AircraftMesh))
    {
        if (!CreateAircraftMesh(AircraftMesh)) return false;
    }
    else
    {
        AddBox(Aircraft, FVector(0, 0, 1), FQuat::Identity, FVector(17, 12, 7), FLinearColor(0.08, 0.14, 0.18));
        for (const TSharedPtr<FJsonValue>& Value : *Motors)
        {
            const TSharedPtr<FJsonObject> Motor = Value->AsObject();
            FVector Position;
            if (!Motor || !VectorField(*Motor, TEXT("position"), Position)) return false;
            const FVector End = ToUnrealPosition(Position);
            if (End.Size() <= 1.0) return false;
            const FQuat Arm = FQuat::FindBetweenNormals(FVector::ForwardVector, End.GetSafeNormal());
            AddBox(Aircraft, End / 2.0, Arm, FVector(End.Size(), 3, 2), FLinearColor(0.07, 0.08, 0.09));
            AddMesh(Aircraft, Cylinder, End + FVector(0, 0, 2), FQuat::Identity, FVector(5, 5, 4), FLinearColor(0.9, 0.46, 0.11));
            AddBox(Aircraft, End + FVector(0, 0, 4), Arm, FVector(16, 1.2, 0.35), FLinearColor(0.11, 0.25, 0.29));
        }
    }

    // Rust owns the motion. The visible vehicle only follows received poses.
    Aircraft->ForEachComponent<UPrimitiveComponent>(false,
        [](UPrimitiveComponent* Component) { Component->SetSimulatePhysics(false); });

    const double Aspect = static_cast<double>(Width) / Height;
    CameraFov = static_cast<float>(FMath::RadiansToDegrees(2 * FMath::Atan(Aspect * FMath::Tan(FMath::DegreesToRadians(VerticalFov * 0.5)))));
    const FTransform Mount(CameraRotation, ToUnrealPosition(CameraPosition));
    OnboardCamera = GetWorld()->SpawnActor<ACameraActor>();
    OnboardCamera->AttachToActor(Aircraft, FAttachmentTransformRules::KeepRelativeTransform);
    OnboardCamera->GetRootComponent()->SetRelativeTransform(Mount);
    OnboardCamera->GetCameraComponent()->SetFieldOfView(CameraFov);
    CreateCaptures(Mount, CameraFov);
    return true;
}

void ABlazeRenderGameMode::CreateCaptures(const FTransform& CameraMount, float HorizontalFov)
{
    RgbTarget = NewObject<UTextureRenderTarget2D>(this);
    RgbTarget->RenderTargetFormat = RTF_RGBA8_SRGB;
    RgbTarget->InitAutoFormat(Width, Height);
    DepthTarget = NewObject<UTextureRenderTarget2D>(this);
    DepthTarget->RenderTargetFormat = RTF_RGBA32f;
    DepthTarget->InitAutoFormat(Width, Height);
    auto AddCapture = [&](UTextureRenderTarget2D* Target, ESceneCaptureSource Source)
    {
        USceneCaptureComponent2D* Capture = NewObject<USceneCaptureComponent2D>(Aircraft);
        Capture->SetupAttachment(Aircraft->GetRootComponent());
        Capture->SetRelativeTransform(CameraMount);
        Capture->CaptureSource = Source;
        Capture->FOVAngle = HorizontalFov;
        Capture->TextureTarget = Target;
        Capture->bCaptureEveryFrame = false;
        Capture->bCaptureOnMovement = false;
        Capture->ShowFlags.SetMotionBlur(false);
        Capture->RegisterComponent();
        return Capture;
    };
    RgbCapture = AddCapture(RgbTarget, SCS_FinalColorLDR);
    DepthCapture = AddCapture(DepthTarget, SCS_SceneDepth);
}

void ABlazeRenderGameMode::AddBoxInstances(const TArray<FTransform>& Instances, FLinearColor Color)
{
    if (Instances.IsEmpty()) return;
    auto* Component = NewObject<UInstancedStaticMeshComponent>(Scene);
    Component->SetupAttachment(Scene->GetRootComponent());
    Component->SetStaticMesh(Cube);
    Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Component->RegisterComponent();
    if (ShapeMaterial)
    {
        auto* Material = Component->CreateDynamicMaterialInstance(0, ShapeMaterial);
        if (Material) Material->SetVectorParameterValue(TEXT("Color"), Color);
    }
    Component->AddInstances(Instances, false);
}

UStaticMeshComponent* ABlazeRenderGameMode::AddBox(AActor* ParentActor, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color)
{
    return AddMesh(ParentActor, Cube, CenterCm, Rotation, SizeCm, Color);
}

UStaticMeshComponent* ABlazeRenderGameMode::AddMesh(AActor* ParentActor, UStaticMesh* Mesh, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color)
{
    UStaticMeshComponent* Component = NewObject<UStaticMeshComponent>(ParentActor);
    Component->SetupAttachment(ParentActor->GetRootComponent());
    Component->SetStaticMesh(Mesh);
    Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Component->SetRelativeTransform(FTransform(Rotation, CenterCm, SizeCm / 100.0));
    if (ShapeMaterial)
    {
        UMaterialInstanceDynamic* Material = Component->CreateDynamicMaterialInstance(0, ShapeMaterial);
        if (Material) Material->SetVectorParameterValue(TEXT("Color"), Color);
    }
    Component->RegisterComponent();
    return Component;
}

// Distance and height per world, and what the camera must not enter. The levels have no Unreal collision, so the camera uses
// the collision shapes of the flight model, the same that the drone can hit. The drone is not one of them, and moving buses,
// cars and people are not either.
void ABlazeRenderGameMode::PrepareFollowCamera(const FJsonObject& Model)
{
    const bool bWide = IsValley(WorldId) || IsTown(WorldId);
    if (IsCampus(WorldId)) FollowCamera.Framing = {3.0, 1.06, 0.96};
    else if (bWide) FollowCamera.Framing = {2.9, 0.98, 0.58};
    const FJsonObject* Flight = ObjectField(Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    if (!Environment) return;

    FollowCamera.Ground.bFlat = ObjectField(*Environment, TEXT("ground")) != nullptr;
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    double Corner[2], Cell = 0;
    int32 Rows = 0, Columns = 0;
    const FJsonObject* Terrain = ObjectField(*Environment, TEXT("terrain"));
    if (Terrain && Terrain->TryGetNumberField(TEXT("rows"), Rows) && Terrain->TryGetNumberField(TEXT("columns"), Columns)
        && Terrain->TryGetNumberField(TEXT("cellSizeM"), Cell) && Numbers(*Terrain, TEXT("cornerM"), MakeArrayView(Corner))
        && Terrain->TryGetArrayField(TEXT("heightsM"), Values) && Rows >= 2 && Columns >= 2 && Cell > 0
        && Values->Num() == static_cast<int64>(Rows) * Columns)
    {
        BlazeFollow::FGround& Ground = FollowCamera.Ground;
        Ground.Rows = Rows;
        Ground.Columns = Columns;
        Ground.Cell = Cell;
        Ground.West = Corner[0] + Cell / 2;
        Ground.North = Corner[1] + Cell / 2 + (Rows - 1) * Cell;
        Ground.Heights.reserve(Values->Num());
        for (const TSharedPtr<FJsonValue>& Value : *Values) Ground.Heights.push_back(Value->AsNumber());
    }

    if (!Environment->TryGetArrayField(TEXT("obstacles"), Values)) return;
    FollowCamera.Shapes.reserve(Values->Num());
    for (const TSharedPtr<FJsonValue>& Value : *Values)
    {
        const TSharedPtr<FJsonObject> Obstacle = Value->AsObject();
        FVector Center, Half;
        double Q[4], Radius = 0, Tall = 0;
        if (!Obstacle || !VectorField(*Obstacle, TEXT("center"), Center) || !Numbers(*Obstacle, TEXT("quaternion"), MakeArrayView(Q))) continue;
        BlazeFollow::FShape Shape;
        Shape.Rotation = {Q[0], Q[1], Q[2], Q[3]};
        const TArray<TSharedPtr<FJsonValue>>* Points = nullptr;
        if (VectorField(*Obstacle, TEXT("halfExtents"), Half)) {}
        else if (Obstacle->TryGetNumberField(TEXT("radius"), Radius) && Obstacle->TryGetNumberField(TEXT("height"), Tall))
        {
            Half = FVector(Radius, Radius, Tall / 2);
            Shape.bCylinder = true;
        }
        else if (Obstacle->TryGetArrayField(TEXT("points"), Points))
        {
            // The box around a hull is close enough for a camera.
            FBox Box(ForceInit);
            for (const TSharedPtr<FJsonValue>& Point : *Points)
            {
                const TArray<TSharedPtr<FJsonValue>>* P = nullptr;
                if (Point->TryGetArray(P) && P->Num() == 3) Box += FVector((*P)[0]->AsNumber(), (*P)[1]->AsNumber(), (*P)[2]->AsNumber());
            }
            if (!Box.IsValid) continue;
            const FVector Middle = Box.GetCenter();
            const BlazeFollow::FVec Shift = Shape.Rotation.Rotate({Middle.X, Middle.Y, Middle.Z});
            Center += FVector(Shift.X, Shift.Y, Shift.Z);
            Half = Box.GetExtent();
        }
        else continue;
        Shape.Center = {Center.X, Center.Y, Center.Z};
        Shape.Half = {Half.X, Half.Y, Half.Z};
        FollowCamera.Shapes.push_back(Shape);
    }
    UE_LOG(LogBlazeRenderer, Display, TEXT("The Follow camera keeps clear of %d collision shapes."), static_cast<int32>(FollowCamera.Shapes.size()));
}

void ABlazeRenderGameMode::MoveFollowCamera(float DeltaSeconds)
{
    const FVector Drone = Aircraft->GetActorLocation() / 100.0;
    const FQuat Turn = Aircraft->GetActorQuat();
    // To the simulator's axes and back: Unreal's Y points the other way.
    const BlazeFollow::FView View = FollowCamera.Update({Drone.X, -Drone.Y, Drone.Z}, {-Turn.X, Turn.Y, -Turn.Z, Turn.W}, DeltaSeconds);
    ChaseCamera->SetActorLocationAndRotation(ToUnrealPosition(FVector(View.Position.X, View.Position.Y, View.Position.Z)),
        FRotator(FMath::RadiansToDegrees(View.Pitch), -FMath::RadiansToDegrees(View.Yaw), 0));
}

void ABlazeRenderGameMode::Tick(float DeltaSeconds)
{
    Super::Tick(DeltaSeconds);
    LogFrameRate();
    if (Control)
    {
        PollControl();
        WatchVideo();
    }
    if (Receiver) ReceivePose();
    if (Aircraft && ChaseCamera && OnboardCamera)
    {
        MoveFollowCamera(DeltaSeconds);
        if (APlayerController* Player = GetWorld()->GetFirstPlayerController())
        {
            AActor* View = bOnboardView ? OnboardCamera.Get() : ChaseCamera.Get();
            if (Player->GetViewTarget() != View) Player->SetViewTarget(View);
        }
        if (!Video) UpdatePreview(bOnboardView ? OnboardCamera.Get() : ChaseCamera.Get());
        else if (PoseReceivedS > 0)
        {
            Video->MarkPose(LastStep, PoseReceivedS);
            PoseReceivedS = 0;
        }
    }
}

// Every five seconds: frames drawn, pictures that reached the app or were lost, and how old their pose was by then.
void ABlazeRenderGameMode::LogFrameRate()
{
    const double Now = FPlatformTime::Seconds();
    const double Frame = Now - LastFrameTime;
    const bool bFirst = LastFrameTime == 0;
    LastFrameTime = Now;
    if (bFirst) return;
    FrameSeconds.Add(Frame);
    FrameWindowS += Frame;
    if (FrameWindowS < 5.0) return;
    FrameSeconds.Sort();
    const double Slow = FrameSeconds[FMath::Min(FrameSeconds.Num() - 1, FrameSeconds.Num() * 95 / 100)];
    FBlazeVideoStream::FStats Shared;
    if (Video) Shared = Video->TakeStats();
    const int32 Saved = PreviewWriter->Saved.exchange(0);
    TArray<double> Delays = MoveTemp(Shared.PoseDelayS);
    {
        FScopeLock Lock(&PreviewWriter->Lock);
        Delays.Append(PreviewWriter->PoseDelayS);
        PreviewWriter->PoseDelayS.Reset();
    }
    Delays.Sort();
    double DelaySum = 0;
    for (double Delay : Delays) DelaySum += Delay;
    const FString DelayText = Delays.IsEmpty() ? FString(TEXT("no new pose")) : FString::Printf(TEXT("pose to picture %.1f ms, slowest 5%% over %.1f ms"),
        1000 * DelaySum / Delays.Num(), 1000 * Delays[FMath::Min(Delays.Num() - 1, Delays.Num() * 95 / 100)]);
    UE_LOG(LogBlazeRenderer, Display, TEXT("Frame rate %.1f fps, slowest 5%% of frames under %.1f fps, preview %.1f per second. ")
        TEXT("Mode %s, picture %dx%d, %d drawn, %d delivered, %d dropped, %s."),
        FrameSeconds.Num() / FrameWindowS, 1.0 / Slow, (Saved + Shared.Delivered) / FrameWindowS,
        Video ? TEXT("shared") : bPreviewMainView || PreviewCapture ? TEXT("jpeg") : TEXT("off"),
        Video ? VideoSize.X : PreviewWriter->SizeX.load(), Video ? VideoSize.Y : PreviewWriter->SizeY.load(),
        FrameSeconds.Num(), Saved + Shared.Delivered, Shared.Dropped + PreviewsMissed, *DelayText);
    PreviewsMissed = 0;
    FrameSeconds.Reset();
    FrameWindowS = 0;
}

void ABlazeRenderGameMode::UpdatePreview(ACameraActor* Camera)
{
    const double Now = FPlatformTime::Seconds();
    if ((!PreviewCapture && !bPreviewMainView) || Now < NextPreviewTime) return;
    if (PreviewWriter->bBusy)
    {
        // One due picture is lost for every wait, however many frames it takes.
        if (!bPreviewMissed) ++PreviewsMissed;
        bPreviewMissed = true;
        return;
    }
    bPreviewMissed = false;
    NextPreviewTime = Now + 0.067;
    PreviewPoseS = PoseReceivedS;
    PoseReceivedS = 0;
    if (bPreviewMainView)
    {
        // Handed to SavePreview when this frame has been drawn.
        FScreenshotRequest::RequestScreenshot(false);
        return;
    }
    PreviewCapture->SetWorldTransform(Camera->GetActorTransform());
    PreviewCapture->FOVAngle = Camera->GetCameraComponent()->FieldOfView;
    PreviewCapture->CaptureScene();
    TArray<FColor> Pixels;
    if (!PreviewTarget->GameThread_GetRenderTargetResource()->ReadPixels(Pixels)) return;
    SavePreview(PreviewTarget->SizeX, PreviewTarget->SizeY, Pixels);
}

void ABlazeRenderGameMode::SavePreview(int32 SizeX, int32 SizeY, const TArray<FColor>& Pixels)
{
    if (Pixels.Num() != SizeX * SizeY || Pixels.IsEmpty() || PreviewWriter->bBusy.exchange(true)) return;
    PreviewWriter->SizeX = SizeX;
    PreviewWriter->SizeY = SizeY;
    Async(EAsyncExecution::ThreadPool, [Writer = PreviewWriter, Path = PreviewPath, Pixels, SizeX, SizeY, PoseS = PreviewPoseS]
    {
        TArray64<uint8> Jpeg;
        const FImageView Image(Pixels.GetData(), SizeX, SizeY);
        const FString PendingPath = Path + TEXT(".tmp");
        if (FImageUtils::CompressImage(Jpeg, TEXT("jpg"), Image, 78) && FFileHelper::SaveArrayToFile(Jpeg, *PendingPath)
            && IFileManager::Get().Move(*Path, *PendingPath, true, false, false, true))
        {
            ++Writer->Saved;
            if (PoseS > 0)
            {
                FScopeLock Lock(&Writer->Lock);
                Writer->PoseDelayS.Add(FPlatformTime::Seconds() - PoseS);
            }
        }
        Writer->bBusy = false;
    });
}

void ABlazeRenderGameMode::ReceivePose()
{
    TSharedRef<FInternetAddr> Sender = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->CreateInternetAddr();
    uint8 Buffer[MaxPacket];
    uint32 Pending = 0;
    double NextTime = 0.0;
    bool bUpdated = false;
    for (int32 Index = 0; Index < 32 && Receiver->HasPendingData(Pending); ++Index)
    {
        int32 Read = 0;
        if (!Receiver->RecvFrom(Buffer, sizeof(Buffer), Read, *Sender) || Read <= 0 || Pending > MaxPacket) continue;
        const FUTF8ToTCHAR Utf8(reinterpret_cast<const ANSICHAR*>(Buffer), Read);
        const TSharedPtr<FJsonObject> Packet = ParseObject(FString(Utf8.Length(), Utf8.Get()));
        FString Id, PacketWorldId, Session;
        double Version = 0.0, Step = 0.0, Time = 0.0;
        FVector Position;
        FQuat Rotation;
        if (!Packet || !Packet->TryGetNumberField(TEXT("version"), Version) || Version != 1.0
            || !Packet->TryGetStringField(TEXT("projectId"), Id) || Id != ProjectId
            || !Packet->TryGetStringField(TEXT("worldId"), PacketWorldId) || PacketWorldId != WorldId
            || !Packet->TryGetStringField(TEXT("sessionId"), Session) || !ValidSession(Session)) continue;
        const FJsonObject* Diagnostic = ObjectField(*Packet, TEXT("diagnostic"));
        const FJsonObject* State = Diagnostic ? ObjectField(*Diagnostic, TEXT("state")) : nullptr;
        if (!State || !State->TryGetNumberField(TEXT("steps"), Step) || !(Step >= 0 && Step < 9007199254740992.0)
            || !State->TryGetNumberField(TEXT("timeS"), Time) || !FMath::IsFinite(Time) || Time < 0.0
            || !VectorField(*State, TEXT("positionM"), Position) || !RotationField(*State, Rotation)) continue;
        if (bControlRequired)
        {
            // Only ready and reset change the session here.
            if (!Control || !Control->AcceptPose(Session, static_cast<int64>(Step))) continue;
        }
        else if (Session != SessionId)
        {
            if (!SessionId.IsEmpty() && Session.Compare(SessionId) < 0) continue;
            SessionId = Session;
            LastStep = -1;
            LastCaptureTime = -1.0;
        }
        if (static_cast<int64>(Step) <= LastStep) continue;
        // The first pose of a flight, or after a reset.
        if (LastStep < 0) FollowCamera.Snap();
        LastStep = static_cast<int64>(Step);
        NextTime = Time;
        PoseReceivedS = FPlatformTime::Seconds();
        const TSharedPtr<FJsonObject>* Lidar = nullptr;
        LastLidar = Packet->TryGetObjectField(TEXT("lidar"), Lidar) && Lidar ? *Lidar : nullptr;
        Aircraft->SetActorLocationAndRotation(ToUnrealPosition(Position), Rotation);
        if (WorldId == TEXT("alamein-v9"))
            Aircraft->AddActorWorldOffset(FVector(0, 0, FBlazeCampusTraffic::SunkCm(*Aircraft)));
        else if (IsTown(WorldId))
            Aircraft->AddActorWorldOffset(FVector(0, 0, FBlazeCampusTraffic::RoadCm(*Aircraft)));
        double Throttle = 0.0;
        const TArray<TSharedPtr<FJsonValue>>* Motors = nullptr;
        if (Diagnostic->TryGetArrayField(TEXT("motors"), Motors) && Motors && !Motors->IsEmpty())
        {
            for (const TSharedPtr<FJsonValue>& Motor : *Motors)
            {
                const TSharedPtr<FJsonObject>* Fields = nullptr;
                double Value = 0.0;
                if (Motor.IsValid() && Motor->TryGetObject(Fields) && Fields && (*Fields)->TryGetNumberField(TEXT("throttle"), Value))
                    Throttle += FMath::Clamp(Value, 0.0, 1.0) / Motors->Num();
            }
        }
        CampusTraffic.BlowDust(Aircraft->GetActorLocation(), Throttle);
        bUpdated = true;
    }
    if (bUpdated) MoveCampus(NextTime);
    if (bUpdated && bSaveCaptures && (LastCaptureTime < 0.0 || NextTime - LastCaptureTime >= CapturePeriodS))
    {
        LastCaptureTime = NextTime;
        SaveCapture(NextTime, LastStep);
    }
}

void ABlazeRenderGameMode::SaveCapture(double SimTime, int64 Step)
{
    const FTransform CameraPose = OnboardCamera->GetActorTransform();
    RgbCapture->CaptureScene();
    DepthCapture->CaptureScene();

    TArray<FColor> Rgb;
    TArray<FLinearColor> Depth;
    FReadSurfaceDataFlags DepthFlags(RCM_MinMax);
    DepthFlags.SetLinearToGamma(false);
    if (!RgbTarget->GameThread_GetRenderTargetResource()->ReadPixels(Rgb)
        || !DepthTarget->GameThread_GetRenderTargetResource()->ReadLinearColorPixels(Depth, DepthFlags)
        || Rgb.Num() != Width * Height || Depth.Num() != Width * Height) return;

    TArray<uint8> Png;
    for (FColor& Pixel : Rgb) Pixel.A = 255;
    FImageUtils::CompressImageArray(Width, Height, Rgb, Png);
    if (Png.IsEmpty()) return;

    const FString PfmHeader = FString::Printf(TEXT("Pf\n%d %d\n-1.0\n"), Width, Height);
    const FTCHARToUTF8 Header(*PfmHeader);
    TArray<uint8> Pfm;
    Pfm.Reserve(Header.Length() + Width * Height * sizeof(float));
    Pfm.Append(reinterpret_cast<const uint8*>(Header.Get()), Header.Length());
    for (int32 Row = Height - 1; Row >= 0; --Row)
    {
        for (int32 Column = 0; Column < Width; ++Column)
        {
            const float Cm = Depth[Row * Width + Column].R;
            const float Metres = FMath::IsFinite(Cm) && Cm > 0.0f ? Cm * 0.01f : 0.0f;
            Pfm.Append(reinterpret_cast<const uint8*>(&Metres), sizeof(Metres));
        }
    }

    const FString Folder = FPaths::Combine(OutputDirectory, SessionId);
    IFileManager::Get().MakeDirectory(*Folder, true);
    const FString Name = FString::Printf(TEXT("%012lld"), static_cast<long long>(Step));
    const FString RgbName = Name + TEXT(".png");
    const FString DepthName = Name + TEXT(".pfm");
    if (!FFileHelper::SaveArrayToFile(Png, *FPaths::Combine(Folder, RgbName))
        || !FFileHelper::SaveArrayToFile(Pfm, *FPaths::Combine(Folder, DepthName)))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Could not write capture files to %s."), *Folder);
        bSaveCaptures = false;
        return;
    }

    const FVector Position = CameraPose.GetLocation();
    const FQuat Quaternion = CameraPose.GetRotation();
    const double FocalPixels = (Width * 0.5) / FMath::Tan(FMath::DegreesToRadians(CameraFov * 0.5));
    const TSharedRef<FJsonObject> Metadata = MakeShared<FJsonObject>();
    Metadata->SetNumberField(TEXT("timeS"), SimTime);
    Metadata->SetNumberField(TEXT("step"), static_cast<double>(Step));
    Metadata->SetStringField(TEXT("sessionId"), SessionId);
    Metadata->SetStringField(TEXT("projectId"), ProjectId);
    Metadata->SetStringField(TEXT("worldId"), WorldId);
    if (LastLidar.IsValid()) Metadata->SetObjectField(TEXT("lidar"), LastLidar);
    Metadata->SetStringField(TEXT("rgb"), RgbName);
    Metadata->SetStringField(TEXT("depth"), DepthName);
    Metadata->SetStringField(TEXT("depthConvention"), TEXT("camera-forward metres; zero for invalid"));
    Metadata->SetNumberField(TEXT("width"), Width);
    Metadata->SetNumberField(TEXT("height"), Height);
    Metadata->SetNumberField(TEXT("fx"), FocalPixels);
    Metadata->SetNumberField(TEXT("fy"), FocalPixels);
    Metadata->SetNumberField(TEXT("cx"), (Width - 1) * 0.5);
    Metadata->SetNumberField(TEXT("cy"), (Height - 1) * 0.5);
    Metadata->SetArrayField(TEXT("cameraPositionM"), JsonNumbers({Position.X / 100, -Position.Y / 100, Position.Z / 100}));
    Metadata->SetArrayField(TEXT("cameraQuaternionXyzw"), JsonNumbers({-Quaternion.X, Quaternion.Y, -Quaternion.Z, Quaternion.W}));
    FString Json;
    if (FJsonSerializer::Serialize(Metadata, TJsonWriterFactory<>::Create(&Json))
        && !FFileHelper::SaveStringToFile(Json, *FPaths::Combine(Folder, Name + TEXT(".json")), FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Could not write capture metadata to %s."), *Folder);
        bSaveCaptures = false;
    }
}

void ABlazeRenderGameMode::EndPlay(const EEndPlayReason::Type Reason)
{
    UGameViewportClient::OnScreenshotCaptured().Remove(MainViewHandle);
    StopVideo();
    FPlatformProcess::CloseProc(Desktop);
    Control.Reset();
    if (Receiver)
    {
        ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(Receiver);
        Receiver = nullptr;
    }
    Super::EndPlay(Reason);
}
