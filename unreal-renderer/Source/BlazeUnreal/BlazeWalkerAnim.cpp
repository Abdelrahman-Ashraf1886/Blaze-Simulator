#include "BlazeWalkerAnim.h"

#include "Animation/AnimInstanceProxy.h"
#include "Animation/AnimSequence.h"
#include "AnimationRuntime.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(BlazeWalkerAnim)

namespace
{
// Poses are worked out on other threads, so the values are copied first.
struct FBlazeWalkerProxy : public FAnimInstanceProxy
{
    explicit FBlazeWalkerProxy(UAnimInstance* Instance) : FAnimInstanceProxy(Instance) {}

    virtual void PreUpdate(UAnimInstance* Instance, float DeltaSeconds) override
    {
        FAnimInstanceProxy::PreUpdate(Instance, DeltaSeconds);
        const UBlazeWalkerAnim* Walker = CastChecked<UBlazeWalkerAnim>(Instance);
        Walk = Walker->Walk;
        Idle = Walker->Idle;
        WalkTime = Walker->WalkTime;
        IdleTime = Walker->IdleTime;
        WalkWeight = Walker->WalkWeight;
    }

    virtual bool Evaluate(FPoseContext& Output) override
    {
        if (!Walk || !Idle) return false;
        const bool bWalk = WalkWeight > 0.001f;
        FAnimationPoseData Pose(Output);
        (bWalk ? Walk : Idle)->GetAnimationPose(Pose, FAnimExtractContext(bWalk ? WalkTime : IdleTime));
        if (bWalk && WalkWeight < 0.999f)
        {
            FPoseContext Standing(Output);
            FAnimationPoseData StandingPose(Standing);
            Idle->GetAnimationPose(StandingPose, FAnimExtractContext(IdleTime));
            FAnimationRuntime::BlendTwoPosesTogetherInPlace(Pose, StandingPose, WalkWeight);
        }
        return true;
    }

    // Kept alive by the instance.
    const UAnimSequence* Walk = nullptr;
    const UAnimSequence* Idle = nullptr;
    double WalkTime = 0.0;
    double IdleTime = 0.0;
    float WalkWeight = 0.0f;
};
}

FAnimInstanceProxy* UBlazeWalkerAnim::CreateAnimInstanceProxy()
{
    return new FBlazeWalkerProxy(this);
}
