#pragma once

#include <atomic>

#include "CoreMinimal.h"
#include "BlazeControlCore.h"
#include "Containers/Queue.h"
#include "HAL/Runnable.h"

class FEvent;
class FRunnableThread;
class ISlateViewportProvider;
class SWindow;

// Shares finished frames with the desktop as Direct3D 12 textures, without a CPU copy. See "Shared video" in PROTOCOL.md.
// Windows with Direct3D 12 only. Start fails with a reason everywhere else, and the caller falls back to JPEG.
//
// Threads: the Game Thread starts, stops and releases. The Render Thread copies the finished frame into a free texture.
// A small thread waits until the GPU has finished that copy and only then announces the frame.
class FBlazeVideoStream : public FRunnable, public TSharedFromThis<FBlazeVideoStream, ESPMode::ThreadSafe>
{
public:
    static constexpr int32 MaxBuffers = 4;

    // Called on the waiting thread. Returns false when the frame could not be sent, which frees its texture.
    using FDeliver = TFunction<bool(const BlazeControl::FVideoFrame&)>;
    // Called on the waiting thread, often. Returns the textures that the desktop gave back.
    using FTakeReleases = TFunction<TArray<BlazeControl::FInbound>()>;

    // The GPU that Unreal draws with.
    static void DescribeGpu(BlazeControl::FVideoReady& Out);

    FBlazeVideoStream(FIntPoint InSize, int32 InBuffers, FDeliver InDeliver, FTakeReleases InTakeReleases);
    virtual ~FBlazeVideoStream() override;

    // Creates the textures and gives the process its own handles to them. Fills Ready, or Reason on failure.
    bool Start(std::int64_t StreamId, uint32 ProcessId, BlazeControl::FVideoReady& Ready, FString& Reason);
    void Close();
    // Unreal calls this while it deletes the thread, so it must not delete anything itself.
    virtual void Stop() override { bRunning = false; }

    // The pose that the frame now being built will show.
    void MarkPose(int64 Step, double ReceivedS);

    // The desktop no longer uses this texture.
    void Release(const BlazeControl::FInbound& Message);

    struct FStats
    {
        int32 Delivered = 0;
        int32 Dropped = 0;
        TArray<double> PoseDelayS;
    };
    FStats TakeStats();

private:
    struct FImpl;
    struct FPendingFrame
    {
        BlazeControl::FVideoFrame Frame;
        uint64 FenceValue = 0;
        double PoseReceivedS = 0;
    };

    virtual uint32 Run() override;
    void ReleaseReturned();
    void SignalFrame_RenderThread();
    void CopyFrame_RenderThread(SWindow& Window, ISlateViewportProvider& Viewport);

    const FIntPoint Size;
    const int32 Buffers;
    const FDeliver Deliver;
    const FTakeReleases TakeReleases;
    TUniquePtr<FImpl> Impl;
    std::int64_t Stream = 0;

    // Frame number that occupies each texture, or 0 when it is free.
    std::atomic<int64> InUse[MaxBuffers];
    TQueue<FPendingFrame, EQueueMode::Spsc> Pending;
    FEvent* Wake = nullptr;
    FRunnableThread* Thread = nullptr;
    std::atomic<bool> bRunning{false};
    FDelegateHandle BackBufferHandle;

    // Render Thread only.
    int64 NextFrame = 0;
    uint64 FenceValue = 0;
    int32 NextBuffer = 0;
    int64 PoseStep = -1;
    double PoseReceivedS = 0;

    std::atomic<int32> Dropped{0};
    FCriticalSection StatsLock;
    FStats Stats;
};
