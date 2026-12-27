#pragma once

#include <atomic>

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "BlazeControlClient.h"
#include "BlazeCampusPath.h"
#include "BlazeCampusTraffic.h"
#include "BlazeRenderGameMode.generated.h"

class ACameraActor;
class FJsonObject;
class FSocket;
class ULevel;
class UMaterialInterface;
class USceneCaptureComponent2D;
class UStaticMesh;
class UStaticMeshComponent;
class UTextureRenderTarget2D;

UCLASS()
class BLAZEUNREAL_API ABlazeRenderGameMode : public AGameModeBase
{
    GENERATED_BODY()

public:
    ABlazeRenderGameMode();
    virtual void Tick(float DeltaSeconds) override;

protected:
    virtual void BeginPlay() override;

private:
    bool LoadCampus(ULevel* LoadedCampus, const FJsonObject& Model);
    static bool MatchesValley(const ULevel& Level, const FJsonObject& Model);
    bool LoadTown(ULevel& Level, const FJsonObject& Model);
    void MoveCampus(double TimeS);
    // Coach, walker 1 and walker 2. Empty for static flights.
    UPROPERTY() TArray<TObjectPtr<AActor>> CampusActors;
    UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> WalkerLimbs;
    BlazeCampus::FPath CampusPaths[3];
    // V9 only: every bus and student of the flight.
    FBlazeCampusTraffic CampusTraffic;
    bool DrawHull(const FJsonObject& Obstacle, FVector Center, FQuat Rotation, FLinearColor Color);
    bool CreateTerrain(const FJsonObject& Terrain, FLinearColor Color);
    bool LoadWorld(const TSharedPtr<FJsonObject>& Model);
    void DetailWarehouseRack(FVector Center, FVector Half, FQuat Rotation);
    void DetailCityBuilding(FVector Center, FVector Half, FQuat Rotation, FLinearColor Color);
    bool CreateAircraftMesh(const FString& Encoded);
    bool CreateAircraft(const TSharedPtr<FJsonObject>& Model);
    void CreateCaptures(const FTransform& CameraMount, float HorizontalFov);
    void ReceivePose();
    void StartControl(const FJsonObject& Model);
    void PollControl();
    void MeasurePlacement(const UStaticMeshComponent* Component, bool bCylinder, const FJsonObject& Obstacle, FVector CenterM, FVector HalfM);
    void LogFrameRate();
    void SavePreview(int32 SizeX, int32 SizeY, const TArray<FColor>& Pixels);
    virtual void EndPlay(const EEndPlayReason::Type Reason) override;
    void UpdatePreview(ACameraActor* Camera);
    void SaveCapture(double SimTime, int64 Step);
    void AddBoxInstances(const TArray<FTransform>& Instances, FLinearColor Color);
    UStaticMeshComponent* AddBox(AActor* ParentActor, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color);
    UStaticMeshComponent* AddMesh(AActor* ParentActor, UStaticMesh* Mesh, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color);

    UPROPERTY() TObjectPtr<AActor> Scene;
    UPROPERTY() TObjectPtr<AActor> Aircraft;
    UPROPERTY() TObjectPtr<ACameraActor> ChaseCamera;
    UPROPERTY() TObjectPtr<ACameraActor> OnboardCamera;
    UPROPERTY() TObjectPtr<UStaticMesh> Cube;
    UPROPERTY() TObjectPtr<UStaticMesh> Cylinder;
    UPROPERTY() TObjectPtr<UMaterialInterface> ShapeMaterial;
    UPROPERTY() TObjectPtr<UMaterialInterface> SurfaceMaterial;
    UPROPERTY() TObjectPtr<USceneCaptureComponent2D> RgbCapture;
    UPROPERTY() TObjectPtr<USceneCaptureComponent2D> DepthCapture;
    UPROPERTY() TObjectPtr<UTextureRenderTarget2D> RgbTarget;
    UPROPERTY() TObjectPtr<UTextureRenderTarget2D> DepthTarget;
    UPROPERTY() TObjectPtr<USceneCaptureComponent2D> PreviewCapture;
    UPROPERTY() TObjectPtr<UTextureRenderTarget2D> PreviewTarget;
    FString PreviewPath;
    double NextPreviewTime = 0;
    // Real seconds of each frame since the last frame rate line in the log.
    TArray<double> FrameSeconds;
    double LastFrameTime = 0;
    double FrameWindowS = 0;
    struct FPreviewWriter
    {
        std::atomic<bool> bBusy{false};
        std::atomic<int32> Saved{0};
    };
    TSharedPtr<FPreviewWriter, ESPMode::ThreadSafe> PreviewWriter = MakeShared<FPreviewWriter, ESPMode::ThreadSafe>();
    // The campus sends the main view, which has Lumen light. Other worlds use PreviewCapture.
    bool bPreviewMainView = false;
    FDelegateHandle MainViewHandle;
    FSocket* Receiver = nullptr;
    // Null in legacy mode, and also when control was requested with unusable arguments.
    TUniquePtr<FBlazeControlClient> Control;
    FString LoadedLevel;
    double MaxPlacementErrorCm = 0;
    bool bPlacementMeasured = false;
    bool bControlRequired = false;
    FString ProjectId;
    FString WorldId;
    FString SessionId;
    FString OutputDirectory;
    TSharedPtr<FJsonObject> LastLidar;
    int64 LastStep = -1;
    double LastCaptureTime = -1.0;
    float CameraFov = 90.0f;
    bool bSaveCaptures = false;
    bool bOnboardView = false;
};
