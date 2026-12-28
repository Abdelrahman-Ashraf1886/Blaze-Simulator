#include "BlazeCampusTraffic.h"

#include "Animation/AnimSequence.h"
#include "BlazeWalkerAnim.h"
#include "Camera/PlayerCameraManager.h"
#include "CollisionQueryParams.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Engine/HitResult.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "FXSystemComponent.h"
#include "GameFramework/GameModeBase.h"
#include "Kismet/GameplayStatics.h"
#include "Materials/MaterialInterface.h"

namespace
{
constexpr double PersonHeightM = 1.75; // The students' meshes, as in build_people.py.

// The rest of the tag that starts with Prefix.
bool TagValue(const AActor& Actor, const TCHAR* Prefix, FString& Out)
{
    for (const FName& Tag : Actor.Tags)
    {
        const FString Name = Tag.ToString();
        if (!Name.StartsWith(Prefix)) continue;
        Out = Name.RightChop(FCString::Strlen(Prefix));
        return true;
    }
    return false;
}

// A length in metres from a tag in millimetres. Without the tag Out stays as it is.
bool TagLength(const AActor& Actor, const TCHAR* Prefix, double& Out)
{
    FString Text;
    if (!TagValue(Actor, Prefix, Text)) return true;
    Out = FCString::Atod(*Text) / 1000.0;
    return Out > 0.05 && Out < 20.0;
}

void Show(AActor& Actor, bool bVisible)
{
    TArray<AActor*> Parts;
    Actor.GetAttachedActors(Parts, true, true);
    Parts.Add(&Actor);
    for (AActor* Part : Parts) Part->SetActorHiddenInGame(!bVisible);
}

// Roads and lawns are drawn a few centimetres above the flat ground of the physics, in Old Town also below it.
double GroundCm(UWorld& World, double X, double Y)
{
    FHitResult Hit;
    const FCollisionQueryParams Params(FName(TEXT("BlazeCampusGround")), true);
    return World.LineTraceSingleByChannel(Hit, FVector(X, Y, 40.0), FVector(X, Y, -20.0), ECC_Visibility, Params)
        ? Hit.ImpactPoint.Z : 0.0;
}

bool ReadPath(const FJsonObject& Mover, BlazeCampus::FPath& Out)
{
    const TArray<TSharedPtr<FJsonValue>>* Points = nullptr;
    if (!Mover.TryGetArrayField(TEXT("path"), Points) || !Points) return false;
    for (const TSharedPtr<FJsonValue>& Value : *Points)
    {
        const TSharedPtr<FJsonObject>* Point = nullptr;
        const TArray<TSharedPtr<FJsonValue>>* Position = nullptr;
        BlazeCampus::FPoint Sample;
        if (!Value.IsValid() || !Value->TryGetObject(Point) || !Point
            || !(*Point)->TryGetNumberField(TEXT("timeMs"), Sample.TimeMs)
            || !(*Point)->TryGetNumberField(TEXT("yawRad"), Sample.YawRad)
            || !(*Point)->TryGetArrayField(TEXT("positionM"), Position) || !Position || Position->Num() != 3) return false;
        for (int32 Axis = 0; Axis < 3; ++Axis)
            if (!(*Position)[Axis]->TryGetNumber(Sample.PositionM[Axis])) return false;
        Out.push_back(Sample);
    }
    return BlazeCampus::ValidLoop(Out);
}
}

bool FBlazeCampusTraffic::Load(ULevel& Level, const FJsonObject& Environment)
{
    Bodies.Reset();
    TMap<FString, AActor*> Cast;
    for (AActor* Actor : Level.Actors)
    {
        FString Id;
        if (!IsValid(Actor) || !TagValue(*Actor, TEXT("BlazeMover_"), Id)) continue;
        Cast.Add(Id, Actor);
        Show(*Actor, false);
    }
    if (!Environment.HasField(TEXT("movers"))) return true;

    const TArray<TSharedPtr<FJsonValue>>* Movers = nullptr;
    if (!Environment.TryGetArrayField(TEXT("movers"), Movers) || !Movers) return false;
    for (const TSharedPtr<FJsonValue>& Value : *Movers)
    {
        const TSharedPtr<FJsonObject>* Found = nullptr;
        if (!Value.IsValid() || !Value->TryGetObject(Found) || !Found) return false;
        const FJsonObject& Mover = **Found;
        FString Id, Shape;
        bool bLoop = false;
        FBody Body;
        if (!Mover.TryGetStringField(TEXT("id"), Id) || !Mover.TryGetStringField(TEXT("type"), Shape)
            || !Mover.TryGetBoolField(TEXT("loop"), bLoop) || !bLoop || !ReadPath(Mover, Body.Path)) return false;
        AActor* Actor = nullptr;
        if (!Cast.RemoveAndCopyValue(Id, Actor) || !Actor) return false;
        Body.Actor = Actor;
        USkeletalMeshComponent* Skin = Actor->FindComponentByClass<USkeletalMeshComponent>();
        Body.bPerson = Shape == TEXT("cylinder");
        if (Body.bPerson != (Skin != nullptr)) return false;
        if (Body.bPerson)
        {
            FString Walk, Idle, Pace;
            double HeightM = 0.0, TallM = PersonHeightM;
            if (!Mover.TryGetNumberField(TEXT("height"), HeightM) || !(HeightM > 0.2 && HeightM < 2.5)
                || !TagLength(*Actor, TEXT("BlazeTall_"), TallM)
                || !TagValue(*Actor, TEXT("BlazeWalk_"), Walk) || !TagValue(*Actor, TEXT("BlazeIdle_"), Idle)) return false;
            UAnimSequence* WalkClip = LoadObject<UAnimSequence>(nullptr, *Walk);
            UAnimSequence* IdleClip = LoadObject<UAnimSequence>(nullptr, *Idle);
            if (!WalkClip || !IdleClip || !(WalkClip->GetPlayLength() > 0.1f) || !(IdleClip->GetPlayLength() > 0.1f)) return false;
            // The animals' clips give the speed at which their feet stand still, the people's the length of two steps.
            if (TagValue(*Actor, TEXT("BlazePace_"), Pace)) Body.StrideM = FCString::Atod(*Pace) / 1000.0 * WalkClip->GetPlayLength();
            else if (!Actor->Tags.ContainsByPredicate([](const FName& Tag) { return Tag.ToString().StartsWith(TEXT("BlazeStride_")); })
                || !TagLength(*Actor, TEXT("BlazeStride_"), Body.StrideM)) return false;
            if (!(Body.StrideM > 0.05)) return false;
            Body.Scale = HeightM / TallM;
            Body.StartPhase = FMath::Frac(Bodies.Num() * 0.6180339887);
            Skin->SetAnimInstanceClass(UBlazeWalkerAnim::StaticClass());
            Body.Anim = ::Cast<UBlazeWalkerAnim>(Skin->GetAnimInstance());
            if (!Body.Anim.IsValid()) return false;
            Body.Anim->Walk = WalkClip;
            Body.Anim->Idle = IdleClip;
            // The game mode calls Move. The pose has to be of the same moment as the place, or feet tremble.
            if (AGameModeBase* Mode = Actor->GetWorld() ? Actor->GetWorld()->GetAuthGameMode() : nullptr) Skin->AddTickPrerequisiteActor(Mode);
            // The world is loaded before the game begins, so Unreal never starts its actors. Without this no pose is ever worked out and people glide on stiff legs.
            if (!Skin->PrimaryComponentTick.IsTickFunctionRegistered()) Skin->RegisterAllComponentTickFunctions(true);
        }
        else
        {
            if (!TagLength(*Actor, TEXT("BlazeWheelRadius_"), Body.WheelRadiusM)
                || !TagLength(*Actor, TEXT("BlazeWheelBase_"), Body.WheelBaseM)) return false;
            TArray<AActor*> Parts;
            Actor->GetAttachedActors(Parts);
            for (AActor* Part : Parts)
            {
                FString Place;
                if (!TagValue(*Part, TEXT("BlazeWheel_"), Place)) continue;
                FWheel Wheel;
                Wheel.Actor = Part;
                Wheel.bFront = Place.StartsWith(TEXT("F"));
                Wheel.bLeft = Place.EndsWith(TEXT("L"));
                Body.Wheels.Add(Wheel);
            }
        }
        Actor->SetActorScale3D(FVector(Body.Scale));
        Show(*Actor, true);
        Bodies.Add(MoveTemp(Body));
    }
    return true;
}

void FBlazeCampusTraffic::Move(double TimeS)
{
    for (FBody& Body : Bodies)
    {
        AActor* Actor = Body.Actor.Get();
        if (!Actor || !Actor->GetWorld()) continue;
        const BlazeCampus::FMotion Now = BlazeCampus::Motion(Body.Path, TimeS, Body.WheelBaseM);
        const double X = Now.PositionM[0] * 100.0, Y = -Now.PositionM[1] * 100.0;
        // Vehicles are modelled looking along +X, people and animals along +Y.
        const BlazeCampus::FGait Gait = Body.bPerson ? BlazeCampus::Gait(Body.Path, TimeS) : BlazeCampus::FGait();
        const double Yaw = -FMath::RadiansToDegrees(Body.bPerson ? Gait.YawRad : Now.YawRad) - (Body.bPerson ? 90.0 : 0.0);
        Actor->SetActorLocationAndRotation(FVector(X, Y, GroundCm(*Actor->GetWorld(), X, Y)), FRotator(0.0, Yaw, 0.0));
        if (UBlazeWalkerAnim* Anim = Body.Anim.Get())
        {
            const double Steps = Gait.DistanceM / (Body.Scale * Body.StrideM) + Body.StartPhase;
            Anim->WalkTime = FMath::Frac(Steps) * Anim->Walk->GetPlayLength();
            Anim->IdleTime = FMath::Fmod(TimeS + Body.StartPhase * 10.0, static_cast<double>(Anim->Idle->GetPlayLength()));
            Anim->WalkWeight = static_cast<float>(Gait.Walk);
            // Far away a step between two poses is less than a pixel, so fewer poses do. Near ones get one for every picture.
            if (const APlayerCameraManager* Eye = UGameplayStatics::GetPlayerCameraManager(Actor, 0))
            {
                const double AwayM = FVector::Dist(Eye->GetCameraLocation(), Actor->GetActorLocation()) / 100.0;
                Anim->GetSkelMeshComponent()->SetComponentTickInterval(AwayM > 80.0 ? 1.0f / 15.0f : AwayM > 40.0 ? 1.0f / 30.0f : 0.0f);
            }
        }
        for (const FWheel& Wheel : Body.Wheels)
        {
            if (!Wheel.Actor.IsValid()) continue;
            // The mesh is a left wheel. Right ones are turned round, so they roll the other way about their own axis.
            const double Roll = FMath::RadiansToDegrees(FMath::Fmod(Now.TravelM / Body.WheelRadiusM, 2.0 * UE_DOUBLE_PI));
            const double Steer = Wheel.bFront ? -FMath::RadiansToDegrees(Now.SteerRad) : 0.0;
            Wheel.Actor->SetActorRelativeRotation(FRotator(Wheel.bLeft ? -Roll : Roll, Steer + (Wheel.bLeft ? 0.0 : 180.0), 0.0));
        }
    }
}

// Niagara systems are reached through their base class, so the viewer needs no Niagara code of its own.
void FBlazeCampusTraffic::ShowEffects(ULevel& Level, bool bOn, bool bNight)
{
    Dust = nullptr;
    DustCloud = nullptr;
    for (AActor* Actor : Level.Actors)
    {
        if (!IsValid(Actor)) continue;
        if (Actor->ActorHasTag(TEXT("BlazeCampusV9Birds")))
        {
            if (auto* Flock = Actor->FindComponentByClass<UStaticMeshComponent>()) Flock->SetVisibility(bOn);
            continue;
        }
        const bool bDrone = Actor->ActorHasTag(TEXT("BlazeDroneDust"));
        if (!bDrone && !Actor->ActorHasTag(TEXT("BlazeCampusV9Effects"))) continue;
        auto* Cloud = Actor->FindComponentByClass<UFXSystemComponent>();
        if (!Cloud) continue;
        Cloud->SetFloatParameter(TEXT("User.Night"), bNight ? 1.0f : 0.0f);
        if (bDrone) Cloud->SetFloatParameter(TEXT("User.Thrust"), 0.0f);
        Cloud->SetVisibility(bOn);
        if (bOn) Cloud->Activate(true);
        else Cloud->Deactivate();
        if (bDrone && bOn)
        {
            Dust = Actor;
            DustCloud = Cloud;
        }
    }
}

double FBlazeCampusTraffic::SunkCm(const AActor& Drone)
{
    const FBox Box = Drone.GetComponentsBoundingBox(true);
    if (!Drone.GetWorld() || !Box.IsValid || Box.Min.Z > 40.0) return 0.0;
    const FVector Centre = Box.GetCenter();
    // More than this is not a road or a lawn: leave the drone where the physics has it.
    const double Sunk = GroundCm(*Drone.GetWorld(), Centre.X, Centre.Y) - Box.Min.Z;
    return Sunk > 0.0 && Sunk < 15.0 ? Sunk : 0.0;
}

double FBlazeCampusTraffic::RoadCm(const AActor& Drone)
{
    const FBox Box = Drone.GetComponentsBoundingBox(true);
    if (!Drone.GetWorld() || !Box.IsValid || Box.Min.Z > 60.0) return 0.0;
    const FVector Centre = Box.GetCenter();
    // All of it on the ground, nothing from 60 cm up, so there is no jump.
    return FMath::Min(0.0, GroundCm(*Drone.GetWorld(), Centre.X, Centre.Y)) * FMath::Clamp(1.0 - Box.Min.Z / 60.0, 0.0, 1.0);
}

void FBlazeCampusTraffic::BlowDust(const FVector& DroneCm, double Throttle)
{
    AActor* Actor = Dust.Get();
    UFXSystemComponent* Cloud = DustCloud.Get();
    if (!Actor || !Cloud || !Actor->GetWorld()) return;
    Actor->SetActorLocation(DroneCm);
    FHitResult Hit;
    const FCollisionQueryParams Params(FName(TEXT("BlazeDroneDust")), true);
    double Thrust = 0.0;
    if (Throttle > 0.02 && Actor->GetWorld()->LineTraceSingleByChannel(Hit, DroneCm + FVector(0, 0, 20), DroneCm - FVector(0, 0, 500), ECC_Visibility, Params))
    {
        const UMaterialInterface* Floor = Hit.GetComponent() ? Hit.GetComponent()->GetMaterial(0) : nullptr;
        const FString Name = Floor ? Floor->GetName() : FString();
        if (Name.Contains(TEXT("sand")) || Name.Contains(TEXT("dirt"))) Thrust = 1.0;
        else if (Name.Contains(TEXT("asphalt")) || Name.Contains(TEXT("paving"))) Thrust = 0.2;
        // About 40 % throttle holds a hover.
        Thrust *= FMath::Min(1.0, Throttle / 0.4);
        Cloud->SetFloatParameter(TEXT("User.Ground"), static_cast<float>(Hit.ImpactPoint.Z));
    }
    Cloud->SetFloatParameter(TEXT("User.Thrust"), static_cast<float>(Thrust));
}
