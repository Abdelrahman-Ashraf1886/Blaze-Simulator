#pragma once

#include "CoreMinimal.h"
#include "BlazeCampusPath.h"

class AActor;
class FJsonObject;
class UBlazeWalkerAnim;
class UFXSystemComponent;
class ULevel;

// The buses and students of the V9 campus and the cars, people and animals of Old Town, placed from the flight's own movers
// and its own clock. The level only supplies the bodies: build_flight.py and build_city.py tag them. Nothing here has collision.
class FBlazeCampusTraffic
{
public:
    // Takes the bodies this flight moves and hides the others. False when the flight has a mover without a body.
    bool Load(ULevel& Level, const FJsonObject& Environment);
    void Move(double TimeS);

    // Dust, sand, leaves, birds and, at night, insects. Pictures only: LiDAR and range come from the simulator.
    void ShowEffects(ULevel& Level, bool bOn, bool bNight);
    // The dust ring under the drone, by its height and mean throttle.
    void BlowDust(const FVector& DroneCm, double Throttle);
    // How far the drone's lowest point is below the drawn ground, which lies a little above the flat ground of the physics.
    static double SunkCm(const AActor& Drone);
    // Old Town's roads are drawn below its pavements, where the physics is flat: how far to lower a drone that is close to one.
    static double RoadCm(const AActor& Drone);

private:
    struct FWheel
    {
        TWeakObjectPtr<AActor> Actor;
        bool bLeft = false;
        bool bFront = false;
    };
    struct FBody
    {
        TWeakObjectPtr<AActor> Actor;
        BlazeCampus::FPath Path;
        bool bPerson = false;
        double Scale = 1.0;
        // A person only.
        TWeakObjectPtr<UBlazeWalkerAnim> Anim;
        double StrideM = 1.4;    // Two steps in the walk clip, before Scale.
        double StartPhase = 0.0; // Everybody is somewhere else in the step.
        // A vehicle only.
        double WheelRadiusM = 0.5; // life/life.json, unless the level says otherwise.
        double WheelBaseM = 5.9;
        TArray<FWheel> Wheels;
    };
    TArray<FBody> Bodies;
    TWeakObjectPtr<AActor> Dust;
    TWeakObjectPtr<UFXSystemComponent> DustCloud;
};
