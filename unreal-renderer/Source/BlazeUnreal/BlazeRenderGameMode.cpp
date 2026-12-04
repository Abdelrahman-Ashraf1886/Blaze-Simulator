#include "BlazeRenderGameMode.h"

#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Common/UdpSocketBuilder.h"
#include "Components/LightComponent.h"
#include "Components/SceneCaptureComponent2D.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Engine/DirectionalLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/TextureRenderTarget2D.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "ImageUtils.h"
#include "IPAddress.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"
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
        || (WorldId != TEXT("warehouse") && WorldId != TEXT("forest") && WorldId != TEXT("city-street")))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Pass -BlazeModel= with a Warehouse, Forest, or City streets model exported from Blaze."));
        return;
    }

    Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube"));
    Cylinder = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder"));
    ShapeMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Cube || !Cylinder)
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Engine basic-shape assets could not be loaded."));
        return;
    }
    Scene = GetWorld()->SpawnActor<AActor>();
    MakeRoot(Scene);
    if (!LoadWorld(Model) || !CreateAircraft(Model))
    {
        UE_LOG(LogBlazeRenderer, Error, TEXT("Invalid world geometry, motor layout, or camera in the Blaze model."));
        return;
    }

    ADirectionalLight* Sun = GetWorld()->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-55, -30, 0));
    Sun->GetLightComponent()->SetMobility(EComponentMobility::Movable);
    Sun->GetLightComponent()->SetIntensity(4.0f);
    ADirectionalLight* Fill = GetWorld()->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator(-25, 135, 0));
    Fill->GetLightComponent()->SetMobility(EComponentMobility::Movable);
    Fill->GetLightComponent()->SetIntensity(1.2f);
    Fill->GetLightComponent()->SetCastShadow(false);

    ChaseCamera = GetWorld()->SpawnActor<ACameraActor>();
    bOnboardView = FParse::Param(FCommandLine::Get(), TEXT("BlazeOnboard"));
    bSaveCaptures = FParse::Param(FCommandLine::Get(), TEXT("BlazeCapture"));
    FParse::Value(FCommandLine::Get(), TEXT("BlazeOutput="), OutputDirectory);
    if (OutputDirectory.IsEmpty()) OutputDirectory = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("BlazeCaptures"));

    Receiver = FUdpSocketBuilder(TEXT("Blaze Unreal pose receiver"))
        .AsNonBlocking().BoundToEndpoint(FIPv4Endpoint(FIPv4Address(127, 0, 0, 1), Port))
        .WithReceiveBufferSize(262144);
    if (!Receiver) UE_LOG(LogBlazeRenderer, Error, TEXT("Could not bind 127.0.0.1:%u."), Port);
    else UE_LOG(LogBlazeRenderer, Display, TEXT("Waiting for the Blaze project %s on 127.0.0.1:%u."), *ProjectId, Port);
}

bool ABlazeRenderGameMode::LoadWorld(const TSharedPtr<FJsonObject>& Model)
{
    const FJsonObject* Flight = ObjectField(*Model, TEXT("flightStart"));
    const FJsonObject* Environment = Flight ? ObjectField(*Flight, TEXT("environment")) : nullptr;
    const FJsonObject* Visual = ObjectField(*Model, TEXT("visualization"));
    const FJsonObject* ObstacleColors = Visual ? ObjectField(*Visual, TEXT("obstacleColors")) : nullptr;
    const TArray<TSharedPtr<FJsonValue>>* Obstacles = nullptr;
    if (!Environment || Environment->HasField(TEXT("terrain")) || !ObjectField(*Environment, TEXT("ground"))
        || !Environment->TryGetArrayField(TEXT("obstacles"), Obstacles) || !Obstacles || Obstacles->Num() > 50)
    {
        return false;
    }

    AddBox(Scene, FVector(0, 0, -20), FQuat::Identity, FVector(26000, 26000, 40),
        ColorField(Visual, TEXT("groundColor"), FLinearColor(0.38, 0.40, 0.42)));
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
            AddBox(Scene, ToUnrealPosition(Center), Rotation, Half * 200.0, Color);
        }
        else if (Shape == TEXT("cylinder"))
        {
            double Radius = 0.0, HeightMetres = 0.0;
            if (!Obstacle->TryGetNumberField(TEXT("radius"), Radius) || !Obstacle->TryGetNumberField(TEXT("height"), HeightMetres)
                || Radius <= 0.0 || HeightMetres <= 0.0) return false;
            AddMesh(Scene, Cylinder, ToUnrealPosition(Center), Rotation, FVector(Radius * 200, Radius * 200, HeightMetres * 100), Color);
        }
        else return false;
    }
    const TArray<TSharedPtr<FJsonValue>>* Markings = nullptr;
    if (Visual && Visual->TryGetArrayField(TEXT("markings"), Markings) && Markings && Markings->Num() <= 250)
    {
        for (int32 Index = 0; Index < Markings->Num(); ++Index)
        {
            const TSharedPtr<FJsonObject> Mark = (*Markings)[Index]->AsObject();
            double Center[2], Size[2];
            if (!Mark || !Numbers(*Mark, TEXT("center"), MakeArrayView(Center))
                || !Numbers(*Mark, TEXT("size"), MakeArrayView(Size)) || Size[0] <= 0 || Size[1] <= 0) continue;
            AddBox(Scene, FVector(Center[0] * 100, -Center[1] * 100, 0.1 + Index * 0.02),
                FQuat::Identity, FVector(Size[0] * 100, Size[1] * 100, 0.2),
                ColorField(Mark.Get(), TEXT("color"), FLinearColor::White));
        }
    }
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

void ABlazeRenderGameMode::AddBox(AActor* Owner, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color)
{
    AddMesh(Owner, Cube, CenterCm, Rotation, SizeCm, Color);
}

void ABlazeRenderGameMode::AddMesh(AActor* Owner, UStaticMesh* Mesh, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color)
{
    UStaticMeshComponent* Component = NewObject<UStaticMeshComponent>(Owner);
    Component->SetupAttachment(Owner->GetRootComponent());
    Component->SetStaticMesh(Mesh);
    Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Component->SetRelativeTransform(FTransform(Rotation, CenterCm, SizeCm / 100.0));
    if (ShapeMaterial)
    {
        UMaterialInstanceDynamic* Material = Component->CreateDynamicMaterialInstance(0, ShapeMaterial);
        if (Material) Material->SetVectorParameterValue(TEXT("Color"), Color);
    }
    Component->RegisterComponent();
}

void ABlazeRenderGameMode::Tick(float DeltaSeconds)
{
    Super::Tick(DeltaSeconds);
    if (Receiver) ReceivePose();
    if (Aircraft && ChaseCamera && OnboardCamera)
    {
        const FVector Position = Aircraft->GetActorLocation();
        const FVector CameraPosition = Position + FVector(-730, -580, 570);
        ChaseCamera->SetActorLocationAndRotation(CameraPosition, (Position - CameraPosition).Rotation());
        if (APlayerController* Player = GetWorld()->GetFirstPlayerController())
        {
            AActor* View = bOnboardView ? OnboardCamera.Get() : ChaseCamera.Get();
            if (Player->GetViewTarget() != View) Player->SetViewTarget(View);
        }
    }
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
        if (Session != SessionId)
        {
            if (!SessionId.IsEmpty() && Session.Compare(SessionId) < 0) continue;
            SessionId = Session;
            LastStep = -1;
            LastCaptureTime = -1.0;
        }
        if (static_cast<int64>(Step) <= LastStep) continue;
        LastStep = static_cast<int64>(Step);
        NextTime = Time;
        const TSharedPtr<FJsonObject>* Lidar = nullptr;
        LastLidar = Packet->TryGetObjectField(TEXT("lidar"), Lidar) && Lidar ? *Lidar : nullptr;
        Aircraft->SetActorLocationAndRotation(ToUnrealPosition(Position), Rotation);
        bUpdated = true;
    }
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
    if (Receiver)
    {
        ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(Receiver);
        Receiver = nullptr;
    }
    Super::EndPlay(Reason);
}
