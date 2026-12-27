#include "BlazeCampusTraffic.h"

#include "Animation/AnimationAsset.h"
#include "CollisionQueryParams.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Engine/HitResult.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "FXSystemComponent.h"
#include "GameFramework/Actor.h"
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
        Body.Skin = Actor->FindComponentByClass<USkeletalMeshComponent>();
        Body.bPerson = Shape == TEXT("cylinder");
        if (Body.bPerson != Body.Skin.IsValid()) return false;
        if (Body.bPerson)
        {
            FString Pace;
            double HeightM = 0.0, TallM = PersonHeightM;
            if (!Mover.TryGetNumberField(TEXT("height"), HeightM) || !(HeightM > 0.2 && HeightM < 2.5)
                || !TagLength(*Actor, TEXT("BlazeTall_"), TallM)
                || !TagValue(*Actor, TEXT("BlazeWalk_"), Body.Walk) || !TagValue(*Actor, TEXT("BlazeIdle_"), Body.Idle)
                || !TagValue(*Actor, TEXT("BlazePace_"), Pace)) return false;
            Body.Pace = FCString::Atod(*Pace) / 1000.0;
            if (!(Body.Pace > 0.1)) return false;
            Body.Scale = HeightM / TallM;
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
        const double Yaw = -FMath::RadiansToDegrees(Body.bPerson ? Now.TravelYawRad : Now.YawRad) - (Body.bPerson ? 90.0 : 0.0);
        Actor->SetActorLocationAndRotation(FVector(X, Y, GroundCm(*Actor->GetWorld(), X, Y)), FRotator(0.0, Yaw, 0.0));
        if (USkeletalMeshComponent* Skin = Body.Skin.Get())
        {
            const int32 Clip = Now.SpeedMps > 0.05 ? 1 : 0;
            if (Clip != Body.Playing)
            {
                if (UAnimationAsset* Asset = LoadObject<UAnimationAsset>(nullptr, Clip ? *Body.Walk : *Body.Idle))
                    Skin->PlayAnimation(Asset, true);
                Body.Playing = Clip;
            }
            // Feet keep pace with the path.
            Skin->SetPlayRate(static_cast<float>(Clip ? Now.SpeedMps / (Body.Scale * Body.Pace) : 1.0));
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
