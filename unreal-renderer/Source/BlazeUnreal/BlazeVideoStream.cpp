#include "BlazeVideoStream.h"

#include "HAL/Event.h"
#include "HAL/PlatformProcess.h"
#include "HAL/RunnableThread.h"
#include "RHI.h"
#include "RenderingThread.h"

DEFINE_LOG_CATEGORY_STATIC(LogBlazeVideo, Log, All);

#if PLATFORM_WINDOWS

#include "CommonRenderResources.h"
#include "Framework/Application/SlateApplication.h"
#include "GlobalShader.h"
#include "ID3D12DynamicRHI.h"
#include "Modules/ModuleManager.h"
#include "PipelineStateCache.h"
#include "RHICommandList.h"
#include "RHIStaticStates.h"
#include "RendererInterface.h"
#include "Rendering/SlateRenderer.h"
#include "ScreenRendering.h"
#include "Slate/SlateViewportProvider.h"

struct FBlazeVideoStream::FImpl
{
    HANDLE Receiver = nullptr;
    TRefCountPtr<ID3D12Fence> Fence;
    HANDLE FenceEvent = nullptr;
    HANDLE RenderEvent = nullptr;
    FTextureRHIRef Textures[MaxBuffers];
    // Valid in the receiver's process only.
    HANDLE RemoteHandles[MaxBuffers] = {};
};

void FBlazeVideoStream::DescribeGpu(BlazeControl::FVideoReady& Out)
{
    Out.VendorId = GRHIVendorId;
    Out.DeviceId = GRHIDeviceId;
    Out.GpuName = TCHAR_TO_UTF8(*GRHIAdapterName);
}

FBlazeVideoStream::FBlazeVideoStream(FIntPoint InSize, int32 InBuffers, FDeliver InDeliver, FTakeReleases InTakeReleases)
    : Size(InSize)
    , Buffers(FMath::Clamp(InBuffers, 2, MaxBuffers))
    , Deliver(MoveTemp(InDeliver))
    , TakeReleases(MoveTemp(InTakeReleases))
    , Impl(MakeUnique<FImpl>())
{
    for (std::atomic<int64>& Frame : InUse) Frame = 0;
}

FBlazeVideoStream::~FBlazeVideoStream()
{
    Close();
}

bool FBlazeVideoStream::Start(std::int64_t StreamId, uint32 ProcessId, BlazeControl::FVideoReady& Ready, FString& Reason)
{
    check(IsInGameThread() && !Thread);
    if (!IsRHID3D12())
    {
        Reason = TEXT("the viewer does not run on Direct3D 12");
        return false;
    }
    if (!FSlateApplication::IsInitialized() || !FSlateApplication::Get().GetRenderer())
    {
        Reason = TEXT("the viewer has no window to share");
        return false;
    }
    // Only what is needed to place handles there.
    Impl->Receiver = ::OpenProcess(PROCESS_DUP_HANDLE, 0, ProcessId);
    if (!Impl->Receiver)
    {
        Reason = FString::Printf(TEXT("the desktop process could not be opened (error %u)"), ::GetLastError());
        return false;
    }

    Stream = StreamId;
    ID3D12Device* Device = GetID3D12DynamicRHI()->RHIGetDevice(0);
    HRESULT Result = Device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(Impl->Fence.GetInitReference()));
    Impl->FenceEvent = ::CreateEventW(nullptr, 0, 0, nullptr);
    Impl->RenderEvent = ::CreateEventW(nullptr, 0, 0, nullptr);

    // Electron needs an NT handle to a BGRA texture without a keyed mutex. Chromium opens it with Direct3D 11, which
    // accepts a Direct3D 12 texture only as a committed resource with these two flags.
    D3D12_HEAP_PROPERTIES Heap = {};
    Heap.Type = D3D12_HEAP_TYPE_DEFAULT;
    D3D12_RESOURCE_DESC Desc = {};
    Desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    Desc.Width = Size.X;
    Desc.Height = Size.Y;
    Desc.DepthOrArraySize = 1;
    Desc.MipLevels = 1;
    Desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    Desc.SampleDesc.Count = 1;
    Desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS;
    D3D12_CLEAR_VALUE Clear = {};
    Clear.Format = Desc.Format;
    Clear.Color[3] = 1.0f;
    Ready.Handles.clear();
    for (int32 Index = 0; SUCCEEDED(Result) && Index < Buffers; ++Index)
    {
        TRefCountPtr<ID3D12Resource> Resource;
        Result = Device->CreateCommittedResource(&Heap, D3D12_HEAP_FLAG_SHARED, &Desc, D3D12_RESOURCE_STATE_COMMON,
            &Clear, IID_PPV_ARGS(Resource.GetInitReference()));
        if (FAILED(Result)) break;
        HANDLE Local = nullptr;
        Result = Device->CreateSharedHandle(Resource, nullptr, GENERIC_ALL, nullptr, &Local);
        if (FAILED(Result)) break;
        const bool bDuplicated = ::DuplicateHandle(::GetCurrentProcess(), Local, Impl->Receiver, &Impl->RemoteHandles[Index],
            0, 0, DUPLICATE_SAME_ACCESS) != 0;
        if (!bDuplicated) Result = HRESULT_FROM_WIN32(::GetLastError());
        ::CloseHandle(Local);
        if (!bDuplicated) break;
        Impl->Textures[Index] = GetID3D12DynamicRHI()->RHICreateTexture2DFromResource(PF_B8G8R8A8,
            ETextureCreateFlags::RenderTargetable | ETextureCreateFlags::ShaderResource | ETextureCreateFlags::Shared,
            FClearValueBinding::Black, Resource);
        Ready.Handles.push_back(std::to_string(reinterpret_cast<UPTRINT>(Impl->RemoteHandles[Index])));
    }
    if (FAILED(Result) || !Impl->FenceEvent || !Impl->RenderEvent)
    {
        Reason = FString::Printf(TEXT("the shared textures could not be created (0x%08x)"), static_cast<uint32>(Result));
        Close();
        return false;
    }
    Ready.Stream = Stream;
    Ready.Width = Size.X;
    Ready.Height = Size.Y;
    const LUID Luid = Device->GetAdapterLuid();
    Ready.GpuLuid = std::to_string(Luid.HighPart) + ":" + std::to_string(Luid.LowPart);
    DescribeGpu(Ready);

    Wake = FPlatformProcess::GetSynchEventFromPool(false);
    bRunning = true;
    Thread = FRunnableThread::Create(this, TEXT("Blaze shared video"), 64 * 1024, TPri_AboveNormal);
    // The delegate is raised on the Render Thread for the finished frame, also with -RenderOffscreen.
    BackBufferHandle = FSlateApplication::Get().GetRenderer()->OnBackBufferReadyToPresent().AddLambda(
        [Weak = AsWeak()](SWindow& Window, ISlateViewportProvider& Viewport)
        {
            if (const TSharedPtr<FBlazeVideoStream, ESPMode::ThreadSafe> Pinned = Weak.Pin())
                Pinned->CopyFrame_RenderThread(Window, Viewport);
        });
    UE_LOG(LogBlazeVideo, Display, TEXT("Sharing %dx%d pictures from %s with process %u in %d textures."),
        Size.X, Size.Y, *GRHIAdapterName, ProcessId, Buffers);
    return true;
}

void FBlazeVideoStream::Close()
{
    bRunning = false;
    if (BackBufferHandle.IsValid())
    {
        if (FSlateApplication::IsInitialized() && FSlateApplication::Get().GetRenderer())
            FSlateApplication::Get().GetRenderer()->OnBackBufferReadyToPresent().Remove(BackBufferHandle);
        BackBufferHandle.Reset();
        // No copy may still use the textures or signal the fence after this.
        FlushRenderingCommands();
    }
    if (Thread)
    {
        Wake->Trigger();
        Thread->WaitForCompletion();
        delete Thread;
        Thread = nullptr;
        FPlatformProcess::ReturnSynchEventToPool(Wake);
        Wake = nullptr;
    }
    Pending.Empty();
    for (int32 Index = 0; Index < MaxBuffers; ++Index)
    {
        // Close the receiver's copy of the handle. Electron holds its own duplicate while it draws a picture, and that
        // keeps the texture alive.
        if (Impl->RemoteHandles[Index] && Impl->Receiver)
            ::DuplicateHandle(Impl->Receiver, Impl->RemoteHandles[Index], nullptr, nullptr, 0, 0, DUPLICATE_CLOSE_SOURCE);
        Impl->RemoteHandles[Index] = nullptr;
        Impl->Textures[Index].SafeRelease();
        InUse[Index] = 0;
    }
    if (Impl->FenceEvent) ::CloseHandle(Impl->FenceEvent);
    if (Impl->RenderEvent) ::CloseHandle(Impl->RenderEvent);
    if (Impl->Receiver) ::CloseHandle(Impl->Receiver);
    Impl->FenceEvent = nullptr;
    Impl->RenderEvent = nullptr;
    Impl->Receiver = nullptr;
    Impl->Fence.SafeRelease();
}

void FBlazeVideoStream::CopyFrame_RenderThread(SWindow&, ISlateViewportProvider& Viewport)
{
    if (!bRunning) return;
    FRHITexture* Source = Viewport.GetBackBufferResource();
    if (!Source) return;
    int32 Buffer = INDEX_NONE;
    for (int32 Offset = 0; Offset < Buffers && Buffer == INDEX_NONE; ++Offset)
    {
        const int32 Candidate = (NextBuffer + Offset) % Buffers;
        if (InUse[Candidate] == 0) Buffer = Candidate;
    }
    // Every texture is still with the desktop. This picture is lost, and the next one will be newer.
    if (Buffer == INDEX_NONE)
    {
        ++Dropped;
        SignalFrame_RenderThread();
        return;
    }
    NextBuffer = (Buffer + 1) % Buffers;
    const int64 Frame = ++NextFrame;
    InUse[Buffer] = Frame;

    FRHICommandListImmediate& RHICmdList = FRHICommandListExecutor::GetImmediateCommandList();
    FRHITexture* Target = Impl->Textures[Buffer];
    RHICmdList.Transition({FRHITransitionInfo(Source, ERHIAccess::Unknown, ERHIAccess::SRVGraphics),
        FRHITransitionInfo(Target, ERHIAccess::Unknown, ERHIAccess::RTV)});
    // The back buffer may have ten bits per channel and any alpha. Draw into eight bits and leave alpha at one.
    FRHIRenderPassInfo Pass(Target, ERenderTargetActions::Clear_Store);
    RHICmdList.BeginRenderPass(Pass, TEXT("BlazeSharedVideo"));
    {
        RHICmdList.SetViewport(0, 0, 0, Size.X, Size.Y, 1);
        FGraphicsPipelineStateInitializer Pipeline;
        RHICmdList.ApplyCachedRenderTargets(Pipeline);
        Pipeline.BlendState = TStaticBlendState<CW_RGB>::GetRHI();
        Pipeline.RasterizerState = TStaticRasterizerState<>::GetRHI();
        Pipeline.DepthStencilState = TStaticDepthStencilState<false, CF_Always>::GetRHI();
        FGlobalShaderMap* Shaders = GetGlobalShaderMap(GMaxRHIFeatureLevel);
        TShaderMapRef<FScreenVS> VertexShader(Shaders);
        TShaderMapRef<FScreenPS> PixelShader(Shaders);
        Pipeline.BoundShaderState.VertexDeclarationRHI = GFilterVertexDeclaration.VertexDeclarationRHI;
        Pipeline.BoundShaderState.VertexShaderRHI = VertexShader.GetVertexShader();
        Pipeline.BoundShaderState.PixelShaderRHI = PixelShader.GetPixelShader();
        Pipeline.PrimitiveType = PT_TriangleList;
        SetGraphicsPipelineState(RHICmdList, Pipeline, 0);
        FRHISamplerState* Sampler = Source->GetSizeXY() == Size
            ? TStaticSamplerState<SF_Point>::GetRHI() : TStaticSamplerState<SF_Bilinear>::GetRHI();
        SetShaderParametersLegacyPS(RHICmdList, PixelShader, Sampler, Source);
        FModuleManager::GetModuleChecked<IRendererModule>(TEXT("Renderer")).DrawRectangle(
            RHICmdList, 0, 0, Size.X, Size.Y, 0, 0, 1, 1, Size, FIntPoint(1, 1), VertexShader, EDRF_Default);
    }
    RHICmdList.EndRenderPass();
    RHICmdList.Transition({FRHITransitionInfo(Source, ERHIAccess::SRVGraphics, ERHIAccess::Present),
        FRHITransitionInfo(Target, ERHIAccess::RTV, ERHIAccess::SRVMask)});
    SignalFrame_RenderThread();

    FPendingFrame Next;
    Next.Frame.Stream = Stream;
    Next.Frame.Buffer = Buffer;
    Next.Frame.Frame = Frame;
    Next.Frame.Step = PoseStep;
    Next.FenceValue = FenceValue;
    Next.PoseReceivedS = PoseReceivedS;
    PoseReceivedS = 0;
    Pending.Enqueue(MoveTemp(Next));
    Wake->Trigger();
}

void FBlazeVideoStream::SignalFrame_RenderThread()
{
    // The signal needs the context that runs the commands, so it is made there, after the copy.
    const uint64 Value = ++FenceValue;
    FRHICommandListExecutor::GetImmediateCommandList().EnqueueLambda([Fence = Impl->Fence, Value](FRHICommandListImmediate& Executing)
    {
        GetID3D12DynamicRHI()->RHISignalManualFence(Executing, Fence, Value);
    });
    // Without a screen nothing stops Unreal from preparing several frames ahead of a busy GPU, and each one makes the
    // picture older. One frame ahead is enough to keep the GPU busy.
    if (Value < 2 || Impl->Fence->GetCompletedValue() >= Value - 1) return;
    if (SUCCEEDED(Impl->Fence->SetEventOnCompletion(Value - 1, Impl->RenderEvent))) ::WaitForSingleObject(Impl->RenderEvent, 100);
}

void FBlazeVideoStream::ReleaseReturned()
{
    for (const BlazeControl::FInbound& Message : TakeReleases()) Release(Message);
}

uint32 FBlazeVideoStream::Run()
{
    while (bRunning)
    {
        FPendingFrame Next;
        if (!Pending.Dequeue(Next))
        {
            bool bWaiting = false;
            for (const std::atomic<int64>& Frame : InUse) bWaiting |= Frame != 0;
            Wake->Wait(bWaiting ? 2 : 100);
            ReleaseReturned();
            continue;
        }
        const uint64 Value = Next.FenceValue;
        while (bRunning && Impl->Fence->GetCompletedValue() < Value)
        {
            // The event may still carry an older frame, so the value is read again after every wait.
            if (FAILED(Impl->Fence->SetEventOnCompletion(Value, Impl->FenceEvent))) FPlatformProcess::Sleep(0.001f);
            else ::WaitForSingleObject(Impl->FenceEvent, 2);
            ReleaseReturned();
        }
        if (!bRunning) break;
        const double Delay = Next.PoseReceivedS > 0 ? FPlatformTime::Seconds() - Next.PoseReceivedS : -1;
        Next.Frame.PoseDelayMs = Delay >= 0 ? Delay * 1000 : -1;
        if (!Deliver(Next.Frame))
        {
            ++Dropped;
            InUse[Next.Frame.Buffer] = 0;
            continue;
        }
        FScopeLock Lock(&StatsLock);
        ++Stats.Delivered;
        if (Delay >= 0) Stats.PoseDelayS.Add(Delay);
    }
    return 0;
}

void FBlazeVideoStream::MarkPose(int64 Step, double ReceivedS)
{
    ENQUEUE_RENDER_COMMAND(BlazeVideoPose)([Shared = AsShared(), Step, ReceivedS](FRHICommandListImmediate&)
    {
        Shared->PoseStep = Step;
        Shared->PoseReceivedS = ReceivedS;
    });
}

#else

struct FBlazeVideoStream::FImpl {};
void FBlazeVideoStream::DescribeGpu(BlazeControl::FVideoReady&) {}
FBlazeVideoStream::FBlazeVideoStream(FIntPoint InSize, int32 InBuffers, FDeliver InDeliver, FTakeReleases InTakeReleases)
    : Size(InSize), Buffers(InBuffers), Deliver(MoveTemp(InDeliver)), TakeReleases(MoveTemp(InTakeReleases)) { for (std::atomic<int64>& Frame : InUse) Frame = 0; }
FBlazeVideoStream::~FBlazeVideoStream() {}
bool FBlazeVideoStream::Start(std::int64_t, uint32, BlazeControl::FVideoReady&, FString& Reason)
{
    Reason = TEXT("shared textures need Windows");
    return false;
}
void FBlazeVideoStream::Close() {}
void FBlazeVideoStream::CopyFrame_RenderThread(SWindow&, ISlateViewportProvider&) {}
uint32 FBlazeVideoStream::Run() { return 0; }
void FBlazeVideoStream::MarkPose(int64, double) {}

#endif

void FBlazeVideoStream::Release(const BlazeControl::FInbound& Message)
{
    // A late release of an older frame or stream must not free a texture that is in use again.
    int64 Frame = Message.FrameNumber;
    if (Message.Stream == Stream && Message.Buffer >= 0 && Message.Buffer < Buffers && Frame > 0)
        InUse[Message.Buffer].compare_exchange_strong(Frame, 0);
}

FBlazeVideoStream::FStats FBlazeVideoStream::TakeStats()
{
    FScopeLock Lock(&StatsLock);
    FStats Taken = MoveTemp(Stats);
    Stats = FStats();
    Taken.Dropped = Dropped.exchange(0);
    return Taken;
}
