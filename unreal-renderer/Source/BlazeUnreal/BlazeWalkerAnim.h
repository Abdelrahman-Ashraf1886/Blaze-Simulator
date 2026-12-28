#pragma once

#include "CoreMinimal.h"
#include "Animation/AnimInstance.h"
#include "BlazeWalkerAnim.generated.h"

class UAnimSequence;

// The pose of one person or animal: a moment of its walk mixed with a moment of its quiet stand. It has no clock of its own.
// BlazeCampusTraffic.cpp sets both moments, from the distance walked and from the simulation time, so a pause of the flight stops the legs too.
UCLASS(Transient, NotBlueprintable)
class UBlazeWalkerAnim : public UAnimInstance
{
    GENERATED_BODY()

public:
    UPROPERTY(Transient)
    TObjectPtr<UAnimSequence> Walk;
    UPROPERTY(Transient)
    TObjectPtr<UAnimSequence> Idle;
    double WalkTime = 0.0;
    double IdleTime = 0.0;
    float WalkWeight = 0.0f;

protected:
    virtual FAnimInstanceProxy* CreateAnimInstanceProxy() override;
};
