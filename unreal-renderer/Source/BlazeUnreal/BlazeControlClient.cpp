#include "BlazeControlClient.h"

#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Interfaces/IPv4/IPv4Address.h"
#include "Interfaces/IPv4/IPv4Endpoint.h"
#include "IPAddress.h"
#include "Misc/CString.h"
#include "Misc/Parse.h"
#include "Misc/SecureHash.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "SocketSubsystem.h"
#include "Sockets.h"
#include "SocketTypes.h"

#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <winsock2.h>
#include <iphlpapi.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

DEFINE_LOG_CATEGORY_STATIC(LogBlazeControl, Log, All);

namespace BlazeControlGlue
{
using namespace BlazeControl;

constexpr int32 ReadBytes = 16 * 1024;
constexpr int32 MaxReadsPerPoll = 32;

FString ToFString(const std::string& Text)
{
    const FUTF8ToTCHAR Converted(reinterpret_cast<const ANSICHAR*>(Text.data()), static_cast<int32>(Text.size()));
    return FString(Converted.Length(), Converted.Get());
}

std::string ToUtf8(const FString& Text)
{
    const FTCHARToUTF8 Converted(*Text, Text.Len());
    return std::string(reinterpret_cast<const char*>(Converted.Get()), static_cast<size_t>(Converted.Length()));
}

// FJsonObject::TryGet*Field converts between strings, numbers and booleans. These do not.
bool StrictString(const FJsonObject& Object, const TCHAR* Key, std::string& Out)
{
    const TSharedPtr<FJsonValue> Value = Object.TryGetField(Key);
    if (!Value.IsValid() || Value->Type != EJson::String) return false;
    Out = ToUtf8(Value->AsString());
    return true;
}

bool StrictNumber(const TSharedPtr<FJsonValue>& Value, double& Out)
{
    if (!Value.IsValid() || Value->Type != EJson::Number) return false;
    Out = Value->AsNumber();
    return IsFiniteBits(Out);
}

bool StrictInteger(const FJsonObject& Object, const TCHAR* Key, std::int64_t& Out)
{
    double Value = 0;
    if (!StrictNumber(Object.TryGetField(Key), Value) || FMath::Abs(Value) >= 9007199254740992.0
        || FMath::FloorToDouble(Value) != Value) return false;
    Out = static_cast<std::int64_t>(Value);
    return true;
}

template <size_t Count>
bool StrictNumbers(const TSharedPtr<FJsonValue>& Value, std::array<double, Count>& Out)
{
    if (!Value.IsValid() || Value->Type != EJson::Array) return false;
    const TArray<TSharedPtr<FJsonValue>>& Items = Value->AsArray();
    if (Items.Num() != static_cast<int32>(Count)) return false;
    for (size_t Index = 0; Index < Count; ++Index)
    {
        if (!StrictNumber(Items[static_cast<int32>(Index)], Out[Index])) return false;
    }
    return true;
}

TSharedPtr<FJsonObject> StrictObject(const FJsonObject& Object, const TCHAR* Key)
{
    const TSharedPtr<FJsonValue> Value = Object.TryGetField(Key);
    return Value.IsValid() && Value->Type == EJson::Object ? Value->AsObject() : nullptr;
}

// Anything malformed stays EInbound::Invalid.
FInbound Decode(const std::string& Line)
{
    const FInbound Invalid;
    FInbound Message;
    if (!ValidUtf8(Line)) return Invalid;
    TSharedPtr<FJsonObject> Object;
    const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(ToFString(Line));
    if (!FJsonSerializer::Deserialize(Reader, Object) || !Object.IsValid() || !Reader->GetErrorMessage().IsEmpty())
        return Invalid;
    std::string Type;
    if (!StrictString(*Object, TEXT("type"), Type)) return Invalid;

    if (Type == "heartbeat")
    {
        Message.Type = EInbound::Heartbeat;
    }
    else if (Type == "error")
    {
        if (!StrictString(*Object, TEXT("code"), Message.Code) || !StrictString(*Object, TEXT("reason"), Message.Reason))
            return Invalid;
        Message.Type = EInbound::Error;
    }
    else if (Type == "ready")
    {
        if (!StrictInteger(*Object, TEXT("protocolVersion"), Message.Version)) return Invalid;
        // Another version may use other fields. The session rejects it by its number.
        if (Message.Version == ProtocolVersion && (!StrictString(*Object, TEXT("sessionId"), Message.SessionId)
            || !StrictString(*Object, TEXT("projectId"), Message.ProjectId))) return Invalid;
        Message.Type = EInbound::Ready;
    }
    else if (Type == "worldManifest")
    {
        if (!StrictString(*Object, TEXT("worldId"), Message.WorldId) || !StrictString(*Object, TEXT("frame"), Message.Frame)
            || !StrictString(*Object, TEXT("units"), Message.Units)
            || !StrictInteger(*Object, TEXT("obstacleCount"), Message.ObstacleCount)
            || !StrictString(*Object, TEXT("collidersDigest"), Message.CollidersDigest)) return Invalid;
        Message.Type = EInbound::WorldManifest;
    }
    else if (Type == "reset")
    {
        if (!StrictString(*Object, TEXT("sessionId"), Message.SessionId)
            || !StrictString(*Object, TEXT("reason"), Message.Reason)) return Invalid;
        Message.Type = EInbound::Reset;
    }
    else if (Type == "snapshot")
    {
        const TSharedPtr<FJsonObject> State = StrictObject(*Object, TEXT("state"));
        if (!State.IsValid() || !StrictString(*Object, TEXT("sessionId"), Message.SessionId)
            || !StrictInteger(*State, TEXT("steps"), Message.Step) || Message.Step < 0
            || !StrictNumber(State->TryGetField(TEXT("timeS")), Message.TimeS) || Message.TimeS < 0
            || !StrictNumbers(State->TryGetField(TEXT("positionM")), Message.PositionM)
            || !StrictNumbers(State->TryGetField(TEXT("quaternion")), Message.Quaternion)) return Invalid;
        double Norm = 0;
        for (double Component : Message.Quaternion) Norm += Component * Component;
        if (FMath::Abs(Norm - 1.0) > 0.01) return Invalid;
        Message.Type = EInbound::Snapshot;
    }
    else if (Type == "videoStart")
    {
        const TSharedPtr<FJsonObject> Gpu = StrictObject(*Object, TEXT("gpu"));
        if (!Gpu.IsValid() || !StrictInteger(*Gpu, TEXT("vendorId"), Message.VendorId)
            || !StrictInteger(*Gpu, TEXT("deviceId"), Message.DeviceId)) return Invalid;
        Message.Type = EInbound::VideoStart;
    }
    else if (Type == "videoRelease")
    {
        if (!StrictInteger(*Object, TEXT("stream"), Message.Stream) || !StrictInteger(*Object, TEXT("buffer"), Message.Buffer)
            || !StrictInteger(*Object, TEXT("frame"), Message.FrameNumber)) return Invalid;
        Message.Type = EInbound::VideoRelease;
    }
    else if (Type == "videoStop")
    {
        if (!StrictString(*Object, TEXT("reason"), Message.Reason)) return Invalid;
        Message.Type = EInbound::VideoStop;
    }
    return Message;
}

bool DecodeCollider(const TSharedPtr<FJsonValue>& Value, FCollider& Out)
{
    if (!Value.IsValid() || Value->Type != EJson::Object) return false;
    const TSharedPtr<FJsonObject> Object = Value->AsObject();
    if (!StrictNumbers(Object->TryGetField(TEXT("center")), Out.Center)
        || !StrictNumbers(Object->TryGetField(TEXT("quaternion")), Out.Quaternion)) return false;
    std::string Type = "box";
    if (Object->HasField(TEXT("type")) && !StrictString(*Object, TEXT("type"), Type)) return false;
    if (Type == "box")
    {
        Out.Shape = EShape::Box;
        return StrictNumbers(Object->TryGetField(TEXT("halfExtents")), Out.HalfExtents);
    }
    if (Type == "cylinder")
    {
        Out.Shape = EShape::Cylinder;
        return StrictNumber(Object->TryGetField(TEXT("radius")), Out.Radius)
            && StrictNumber(Object->TryGetField(TEXT("height")), Out.Height);
    }
    const TSharedPtr<FJsonValue> Points = Object->TryGetField(TEXT("points"));
    if (Type != "hull" || !Points.IsValid() || Points->Type != EJson::Array) return false;
    Out.Shape = EShape::Hull;
    for (const TSharedPtr<FJsonValue>& Point : Points->AsArray())
    {
        std::array<double, 3> Coordinates{};
        if (!StrictNumbers(Point, Coordinates)) return false;
        Out.Points.push_back(Coordinates);
    }
    return true;
}
}

bool FBlazeControlClient::IsRequested(const TCHAR* CommandLine)
{
    return FCString::Stristr(CommandLine, TEXT("-BlazeControl=")) != nullptr
        || FParse::Param(CommandLine, TEXT("BlazeControl"));
}

bool FBlazeControlClient::ParseCommandLine(const TCHAR* CommandLine, uint16& OutPort, std::string& OutToken)
{
    FString Endpoint, Token;
    FParse::Value(CommandLine, TEXT("-BlazeControl="), Endpoint);
    FParse::Value(CommandLine, TEXT("-BlazeControlToken="), Token);
    std::uint16_t ParsedPort = 0;
    if (!BlazeControl::ParseEndpoint(BlazeControlGlue::ToUtf8(Endpoint), ParsedPort))
    {
        UE_LOG(LogBlazeControl, Error, TEXT("-BlazeControl must be 127.0.0.1:<port>. No poses will be shown."));
        return false;
    }
    OutToken = BlazeControlGlue::ToUtf8(Token);
    if (!BlazeControl::ValidToken(OutToken))
    {
        UE_LOG(LogBlazeControl, Error, TEXT("-BlazeControlToken is missing or malformed. No poses will be shown."));
        return false;
    }
    OutPort = ParsedPort;
    return true;
}

void FBlazeControlClient::DescribeColliders(const FJsonObject& Model, BlazeControl::FViewerConfig& Config)
{
    using namespace BlazeControlGlue;
    Config.ObstacleCount = 0;
    Config.CollidersDigest.clear();
    const TSharedPtr<FJsonObject> Flight = StrictObject(Model, TEXT("flightStart"));
    const TSharedPtr<FJsonObject> Environment = Flight.IsValid() ? StrictObject(*Flight, TEXT("environment")) : nullptr;
    const TSharedPtr<FJsonValue> Obstacles = Environment.IsValid() ? Environment->TryGetField(TEXT("obstacles")) : nullptr;
    bool bValid = Obstacles.IsValid() && Obstacles->Type == EJson::Array;
    std::vector<FCollider> Colliders;
    if (bValid)
    {
        const TArray<TSharedPtr<FJsonValue>>& Items = Obstacles->AsArray();
        Config.ObstacleCount = Items.Num();
        Colliders.resize(static_cast<size_t>(Items.Num()));
        for (int32 Index = 0; bValid && Index < Items.Num(); ++Index)
            bValid = DecodeCollider(Items[Index], Colliders[static_cast<size_t>(Index)]);
    }
    std::string Text;
    if (!bValid || !ColliderDigestText(Colliders, Text))
    {
        UE_LOG(LogBlazeControl, Error, TEXT("The model has no usable collider list, so its digest cannot match."));
        return;
    }
    uint8 Hash[20];
    FSHA1::HashBuffer(Text.data(), Text.size(), Hash);
    Config.CollidersDigest = ToUtf8(BytesToHex(Hash, sizeof(Hash)).ToLower());
}

FBlazeControlClient::FBlazeControlClient(uint16 InPort, BlazeControl::FViewerConfig Config)
    : Session(MoveTemp(Config))
    , Port(InPort)
{
}

FBlazeControlClient::~FBlazeControlClient()
{
    if (!Socket) return;
    Socket->Close();
    if (ISocketSubsystem* Subsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)) Subsystem->DestroySocket(Socket);
    Socket = nullptr;
}

bool FBlazeControlClient::AcceptPose(const FString& SessionId, int64 Step)
{
    FScopeLock Guard(&Lock);
    return Session.AcceptPose(BlazeControlGlue::ToUtf8(SessionId), Step);
}

bool FBlazeControlClient::SendVideo(const BlazeControl::FOutbound& Message)
{
    FScopeLock Guard(&Lock);
    if (!Socket || !bConnected || !Session.SendVideo(Message, FPlatformTime::Seconds())) return false;
    // A lost connection is noticed by the next Poll.
    return Send() == EIo::Ok;
}

int32 FBlazeControlClient::ActiveConnection() const
{
    FScopeLock Guard(&Lock);
    return Session.GetState() == BlazeControl::EViewerState::Active ? Connections : 0;
}

uint32 FBlazeControlClient::PeerProcessId() const
{
#if PLATFORM_WINDOWS
    FScopeLock Guard(&Lock);
    if (!Socket || !bConnected) return 0;
    const TSharedRef<FInternetAddr> Local = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->CreateInternetAddr();
    Socket->GetAddress(*Local);
    ULONG Bytes = 0;
    ::GetExtendedTcpTable(nullptr, &Bytes, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
    TArray<uint8> Storage;
    // The table can grow between the two calls.
    for (int32 Attempt = 0; Attempt < 4; ++Attempt)
    {
        Bytes += 4096;
        Storage.SetNumUninitialized(static_cast<int32>(Bytes));
        const DWORD Result = ::GetExtendedTcpTable(Storage.GetData(), &Bytes, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
        if (Result == ERROR_INSUFFICIENT_BUFFER) continue;
        if (Result != NO_ERROR) return 0;
        const MIB_TCPTABLE_OWNER_PID* Table = reinterpret_cast<const MIB_TCPTABLE_OWNER_PID*>(Storage.GetData());
        const uint32 Loopback = ::htonl(0x7f000001);
        for (DWORD Index = 0; Index < Table->dwNumEntries; ++Index)
        {
            // The desktop's end: its local port is the one this viewer connected to.
            const MIB_TCPROW_OWNER_PID& Row = Table->table[Index];
            if (Row.dwState == MIB_TCP_STATE_ESTAB && Row.dwLocalAddr == Loopback && Row.dwRemoteAddr == Loopback
                && ::ntohs(static_cast<u_short>(Row.dwLocalPort)) == Port
                && ::ntohs(static_cast<u_short>(Row.dwRemotePort)) == Local->GetPort()) return Row.dwOwningPid;
        }
        return 0;
    }
#endif
    return 0;
}

void FBlazeControlClient::Poll(double NowS, TFunctionRef<void(const FString&)> OnSession,
    TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot, TFunctionRef<void(const BlazeControl::FInbound&)> OnVideo)
{
    TArray<BlazeControl::FInbound> Video;
    {
        FScopeLock Guard(&Lock);
        PollLocked(NowS, OnSession, OnSnapshot, Video);
    }
    for (const BlazeControl::FInbound& Message : Video) OnVideo(Message);
}

void FBlazeControlClient::PollLocked(double NowS, TFunctionRef<void(const FString&)> OnSession,
    TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot, TArray<BlazeControl::FInbound>& Video)
{
    if (Session.ShouldConnect(NowS)) Open(NowS);
    if (!Socket) return;

    if (!bConnected)
    {
        if (IsWritable())
        {
            bConnected = true;
            Session.OnConnected(NowS);
        }
        else if (Socket->GetConnectionState() == SCS_ConnectionError)
        {
            Disconnect(NowS);
            return;
        }
    }
    // Read before the timeout check, then send what both of them queued.
    if (bConnected && Receive(NowS, OnSession, OnSnapshot, Video) == EIo::Lost)
    {
        Disconnect(NowS);
        return;
    }
    Session.Tick(NowS);
    if (Session.ShouldClose(NowS) || (bConnected && Send() == EIo::Lost)) Disconnect(NowS);
}

void FBlazeControlClient::Open(double NowS)
{
    Session.OnConnecting(NowS);
    Framer.Reset();
    Lines.clear();
    bReadLost = false;
    bOversize = false;
    Outgoing.clear();
    OutgoingSent = 0;
    bConnected = false;
    bWriteClosed = false;
    ISocketSubsystem* Subsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM);
    Socket = Subsystem ? Subsystem->CreateSocket(NAME_Stream, TEXT("Blaze control"), FNetworkProtocolTypes::IPv4) : nullptr;
    if (!Socket || !Socket->SetNonBlocking(true))
    {
        Disconnect(NowS);
        return;
    }
    Socket->SetNoDelay(true);
    const TSharedRef<FInternetAddr> Address = FIPv4Endpoint(FIPv4Address(127, 0, 0, 1), Port).ToInternetAddr();
    if (!Socket->Connect(*Address))
    {
        // A nonblocking connect normally reports that it is still in progress.
        const ESocketErrors Error = Subsystem->GetLastErrorCode();
        if (Error != SE_EWOULDBLOCK && Error != SE_EINPROGRESS) Disconnect(NowS);
    }
}

void FBlazeControlClient::Disconnect(double NowS)
{
    Session.OnDisconnected(NowS);
    if (Socket)
    {
        Socket->Close();
        ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->DestroySocket(Socket);
        Socket = nullptr;
    }
    const FString Code = BlazeControlGlue::ToFString(Session.GetCloseCode());
    // The reason may come from the peer. Never let it carry the token into the log.
    const FString Reason = BlazeControlGlue::ToFString(Session.GetCloseReason())
        .Replace(*BlazeControlGlue::ToFString(Session.GetConfig().Token), TEXT("<token>")).Left(200);
    if (Session.GetState() == BlazeControl::EViewerState::Stopped)
    {
        UE_LOG(LogBlazeControl, Error, TEXT("The desktop connection ended for good (%s): %s. No poses will be shown."),
            *Code, *Reason);
    }
    else if (bConnected || !bLoggedWaiting)
    {
        UE_LOG(LogBlazeControl, Warning, TEXT("No desktop connection (%s): %s. Retrying every second."),
            Code.IsEmpty() ? TEXT("connection lost") : *Code, *Reason);
        bLoggedWaiting = true;
    }
    bConnected = false;
}

bool FBlazeControlClient::IsWritable() const
{
    return Socket->Wait(ESocketWaitConditions::WaitForWrite, FTimespan::Zero());
}

FBlazeControlClient::EIo FBlazeControlClient::Receive(double NowS, TFunctionRef<void(const FString&)> OnSession,
    TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot, TArray<BlazeControl::FInbound>& Video)
{
    using namespace BlazeControl;
    ReadLines();
    const std::vector<std::string> Received = std::move(Lines);
    Lines.clear();
    for (const std::string& Line : Received)
    {
        const FInbound Message = BlazeControlGlue::Decode(Line);
        const EViewerState Before = Session.GetState();
        const EEffect Effect = Session.Receive(Message, NowS);
        if (Effect == EEffect::SessionChanged) OnSession(BlazeControlGlue::ToFString(Session.GetSessionId()));
        else if (Effect == EEffect::ApplySnapshot) OnSnapshot(Message);
        else if (Effect == EEffect::Video) Video.Add(Message);
        if (Before != EViewerState::Active && Session.GetState() == EViewerState::Active)
        {
            ++Connections;
            UE_LOG(LogBlazeControl, Display, TEXT("The world matches the desktop model (%lld obstacles, %s)."),
                static_cast<long long>(Session.GetConfig().ObstacleCount),
                Session.HasReportablePlacement() ? TEXT("placement measured") : TEXT("placement not measured"));
        }
    }
    // An over-long line is an invalid message.
    if (bOversize) Session.Receive(FInbound(), NowS);
    return bReadLost ? EIo::Lost : EIo::Ok;
}

void FBlazeControlClient::ReadLines()
{
    uint8 Buffer[BlazeControlGlue::ReadBytes];
    for (int32 Index = 0; Index < BlazeControlGlue::MaxReadsPerPoll && !bReadLost && !bOversize; ++Index)
    {
        int32 Read = 0;
        const bool bRead = Socket->Recv(Buffer, sizeof(Buffer), Read);
        if (Read <= 0)
        {
            // Success without data means nothing is waiting. Failure with zero bytes is an orderly close.
            if (bRead) return;
            const ESocketErrors Error = Read == 0 ? SE_NO_ERROR : ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->GetLastErrorCode();
            bReadLost = Read == 0 || (Error != SE_EWOULDBLOCK && Error != SE_EINTR);
            return;
        }
        bOversize = !Framer.Push(reinterpret_cast<const char*>(Buffer), static_cast<size_t>(Read), Lines);
    }
}

TArray<BlazeControl::FInbound> FBlazeControlClient::TakeReleases()
{
    TArray<BlazeControl::FInbound> Releases;
    FScopeLock Guard(&Lock);
    if (!Socket || !bConnected || Session.GetState() != BlazeControl::EViewerState::Active) return Releases;
    ReadLines();
    for (auto Line = Lines.begin(); Line != Lines.end();)
    {
        BlazeControl::FInbound Message;
        if (Line->find("\"videoRelease\"") != std::string::npos) Message = BlazeControlGlue::Decode(*Line);
        if (Message.Type != BlazeControl::EInbound::VideoRelease
            || Session.Receive(Message, FPlatformTime::Seconds()) != BlazeControl::EEffect::Video)
        {
            ++Line;
            continue;
        }
        Releases.Add(Message);
        Line = Lines.erase(Line);
    }
    return Releases;
}

FBlazeControlClient::EIo FBlazeControlClient::Send()
{
    while (true)
    {
        if (OutgoingSent == Outgoing.size())
        {
            Outgoing.clear();
            OutgoingSent = 0;
            const BlazeControl::FOutbound* Next = Session.GetQueue().Front();
            if (!Next)
            {
                // Let the desktop read the error message before the connection goes away.
                if (Session.GetState() == BlazeControl::EViewerState::Closing && !bWriteClosed)
                {
                    bWriteClosed = true;
                    Socket->Shutdown(ESocketShutdownMode::Write);
                }
                return EIo::Ok;
            }
            Session.GetQueue().MarkFrontStarted();
            Outgoing = Encode(*Next);
        }
        int32 Sent = 0;
        const bool bSent = Socket->Send(reinterpret_cast<const uint8*>(Outgoing.data() + OutgoingSent),
            static_cast<int32>(Outgoing.size() - OutgoingSent), Sent);
        if (!bSent || Sent <= 0)
        {
            const ESocketErrors Error = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM)->GetLastErrorCode();
            return Error == SE_EWOULDBLOCK || Error == SE_EINTR ? EIo::Ok : EIo::Lost;
        }
        OutgoingSent += static_cast<size_t>(Sent);
        if (OutgoingSent == Outgoing.size()) Session.GetQueue().PopFront();
    }
}

std::string FBlazeControlClient::Encode(const BlazeControl::FOutbound& Message) const
{
    using namespace BlazeControl;
    using FWriterFactory = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>;
    const FViewerConfig& Config = Session.GetConfig();
    const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
    const auto SetText = [&Object](const TCHAR* Key, const std::string& Text)
    {
        Object->SetStringField(Key, BlazeControlGlue::ToFString(Text));
    };
    const auto SetNull = [&Object](const TCHAR* Key)
    {
        Object->SetField(Key, MakeShared<FJsonValueNull>());
    };
    switch (Message.Type)
    {
    case EOutbound::Hello:
    {
        TArray<TSharedPtr<FJsonValue>> Versions, Capabilities;
        Versions.Add(MakeShared<FJsonValueNumber>(static_cast<double>(ProtocolVersion)));
        Capabilities.Add(MakeShared<FJsonValueString>(TEXT("pose-udp-v1")));
        Capabilities.Add(MakeShared<FJsonValueString>(TEXT("collision-check")));
        if (Config.Level == "/Game/Blaze/Worlds/Alamein")
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("alamein-v8")));
        if (Config.Level == "/Game/Blaze/Worlds/AlameinV9" || Config.Level == "/Game/Blaze/Worlds/AlameinV9Night")
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("alamein-v9")));
        if (Config.Level == "/Game/Blaze/Worlds/PineValley")
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("pine-valley")));
        if (Config.Level == "/Game/Blaze/Worlds/OldTown")
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("old-town")));
        if (Config.bSharedVideo) Capabilities.Add(MakeShared<FJsonValueString>(TEXT("shared-video-v1")));
        SetText(TEXT("type"), "hello");
        Object->SetArrayField(TEXT("protocolVersions"), Versions);
        SetText(TEXT("token"), Config.Token);
        Object->SetArrayField(TEXT("capabilities"), Capabilities);
        break;
    }
    case EOutbound::WorldStatus:
        SetText(TEXT("type"), "worldStatus");
        Object->SetBoolField(TEXT("accepted"), Message.bAccepted);
        SetText(TEXT("worldId"), Config.WorldId);
        SetText(TEXT("geometry"), Config.Level.empty() ? "collision" : "authored");
        if (Config.Level.empty()) SetNull(TEXT("level"));
        else SetText(TEXT("level"), Config.Level);
        Object->SetNumberField(TEXT("obstacleCount"), static_cast<double>(Config.ObstacleCount));
        SetText(TEXT("collidersDigest"), Config.CollidersDigest);
        if (Session.HasReportablePlacement()) Object->SetNumberField(TEXT("maxPlacementErrorCm"), Config.PlacementErrorCm);
        else SetNull(TEXT("maxPlacementErrorCm"));
        if (Message.Reason.empty()) SetNull(TEXT("reason"));
        else SetText(TEXT("reason"), Message.Reason);
        break;
    case EOutbound::Error:
        SetText(TEXT("type"), "error");
        SetText(TEXT("code"), Message.Code);
        SetText(TEXT("reason"), Message.Reason);
        break;
    case EOutbound::VideoReady:
    {
        const FVideoReady& Video = Message.VideoReady;
        TArray<TSharedPtr<FJsonValue>> Handles;
        for (const std::string& Handle : Video.Handles)
            Handles.Add(MakeShared<FJsonValueString>(BlazeControlGlue::ToFString(Handle)));
        const TSharedRef<FJsonObject> Gpu = MakeShared<FJsonObject>();
        Gpu->SetNumberField(TEXT("vendorId"), static_cast<double>(Video.VendorId));
        Gpu->SetNumberField(TEXT("deviceId"), static_cast<double>(Video.DeviceId));
        Gpu->SetStringField(TEXT("name"), BlazeControlGlue::ToFString(Video.GpuName));
        Gpu->SetStringField(TEXT("luid"), BlazeControlGlue::ToFString(Video.GpuLuid));
        SetText(TEXT("type"), "videoReady");
        Object->SetNumberField(TEXT("stream"), static_cast<double>(Video.Stream));
        Object->SetNumberField(TEXT("width"), static_cast<double>(Video.Width));
        Object->SetNumberField(TEXT("height"), static_cast<double>(Video.Height));
        SetText(TEXT("pixelFormat"), "bgra");
        SetText(TEXT("colorSpace"), "srgb");
        Object->SetArrayField(TEXT("handles"), Handles);
        Object->SetObjectField(TEXT("gpu"), Gpu);
        break;
    }
    case EOutbound::VideoFrame:
    {
        const FVideoFrame& Frame = Message.VideoFrame;
        SetText(TEXT("type"), "videoFrame");
        Object->SetNumberField(TEXT("stream"), static_cast<double>(Frame.Stream));
        Object->SetNumberField(TEXT("buffer"), static_cast<double>(Frame.Buffer));
        Object->SetNumberField(TEXT("frame"), static_cast<double>(Frame.Frame));
        if (Frame.Step >= 0) Object->SetNumberField(TEXT("step"), static_cast<double>(Frame.Step));
        else SetNull(TEXT("step"));
        if (Frame.PoseDelayMs >= 0) Object->SetNumberField(TEXT("poseDelayMs"), Frame.PoseDelayMs);
        else SetNull(TEXT("poseDelayMs"));
        break;
    }
    case EOutbound::VideoFallback:
        SetText(TEXT("type"), "videoFallback");
        SetText(TEXT("code"), Message.Code);
        SetText(TEXT("reason"), Message.Reason);
        // Whether pictures keep coming as JPEG files.
        Object->SetBoolField(TEXT("jpeg"), Message.bAccepted);
        break;
    case EOutbound::Heartbeat:
    case EOutbound::Snapshot: // Never queued by the viewer.
        SetText(TEXT("type"), "heartbeat");
        break;
    }
    FString Json;
    FJsonSerializer::Serialize(Object, FWriterFactory::Create(&Json));
    return BlazeControlGlue::ToUtf8(Json) + '\n';
}
