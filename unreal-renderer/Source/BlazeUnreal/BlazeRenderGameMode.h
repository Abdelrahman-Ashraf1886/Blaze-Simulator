#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "BlazeRenderGameMode.generated.h"

class ACameraActor;
class FJsonObject;
class FSocket;
class UMaterialInterface;
class USceneCaptureComponent2D;
class UStaticMesh;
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
    virtual void EndPlay(const EEndPlayReason::Type Reason) override;

private:
    bool LoadWorld(const TSharedPtr<FJsonObject>& Model);
    bool CreateAircraft(const TSharedPtr<FJsonObject>& Model);
    void CreateCaptures(const FTransform& CameraMount, float HorizontalFov);
    void ReceivePose();
    void SaveCapture(double SimTime, int64 Step);
    void AddBox(AActor* Owner, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color);
    void AddMesh(AActor* Owner, UStaticMesh* Mesh, FVector CenterCm, FQuat Rotation, FVector SizeCm, FLinearColor Color);

    UPROPERTY() TObjectPtr<AActor> Scene;
    UPROPERTY() TObjectPtr<AActor> Aircraft;
    UPROPERTY() TObjectPtr<ACameraActor> ChaseCamera;
    UPROPERTY() TObjectPtr<ACameraActor> OnboardCamera;
    UPROPERTY() TObjectPtr<UStaticMesh> Cube;
    UPROPERTY() TObjectPtr<UStaticMesh> Cylinder;
    UPROPERTY() TObjectPtr<UMaterialInterface> ShapeMaterial;
    UPROPERTY() TObjectPtr<USceneCaptureComponent2D> RgbCapture;
    UPROPERTY() TObjectPtr<USceneCaptureComponent2D> DepthCapture;
    UPROPERTY() TObjectPtr<UTextureRenderTarget2D> RgbTarget;
    UPROPERTY() TObjectPtr<UTextureRenderTarget2D> DepthTarget;
    FSocket* Receiver = nullptr;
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
