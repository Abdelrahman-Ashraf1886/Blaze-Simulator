#pragma once

// Viewer side of unreal-renderer/PROTOCOL.md. Standard library only, so that
// scripts/alamein/unreal/test_control_core.py can test it without Unreal Engine.
// Times are seconds on any monotonic clock supplied by the caller.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <deque>
#include <limits>
#include <string>
#include <utility>
#include <vector>

namespace BlazeControl
{
constexpr std::int64_t ProtocolVersion = 2;
constexpr std::size_t MaxLineBytes = 65536; // Including the newline.
constexpr std::size_t MaxQueuedMessages = 64;
constexpr double HeartbeatPeriodS = 1.0;
constexpr double SilenceTimeoutS = 5.0;
constexpr double ConnectTimeoutS = 5.0;
constexpr double ReconnectDelayS = 1.0;
constexpr double CloseGraceS = 1.0;
constexpr double MaxPlacementErrorCm = 2.0;

// Unreal compiles with fast floating point, where std::isfinite may be folded away.
inline bool IsFiniteBits(double Value)
{
    std::uint64_t Bits = 0;
    std::memcpy(&Bits, &Value, sizeof(Bits));
    return (Bits & 0x7ff0000000000000ull) != 0x7ff0000000000000ull;
}

// ---------------------------------------------------------------------------------------------
// Launch arguments

inline bool ParseEndpoint(const std::string& Text, std::uint16_t& Port)
{
    const std::string Host = "127.0.0.1:";
    if (Text.compare(0, Host.size(), Host) != 0) return false;
    const std::string Digits = Text.substr(Host.size());
    if (Digits.empty() || Digits.size() > 5 || Digits[0] == '0') return false;
    std::uint32_t Value = 0;
    for (char Digit : Digits)
    {
        if (Digit < '0' || Digit > '9') return false;
        Value = Value * 10 + static_cast<std::uint32_t>(Digit - '0');
    }
    if (Value > 65535) return false;
    Port = static_cast<std::uint16_t>(Value);
    return true;
}

inline bool ValidToken(const std::string& Token)
{
    return Token.size() == 32 && Token.find_first_not_of("0123456789abcdef") == std::string::npos;
}

// 1 to 24 digits, and for a SITL bridge a dash and its process ID of 1 to 12 digits.
inline bool ValidSessionId(const std::string& Session)
{
    const auto Digits = [](const std::string& Text, std::size_t Max)
    {
        return !Text.empty() && Text.size() <= Max && Text.find_first_not_of("0123456789") == std::string::npos;
    };
    const std::size_t Dash = Session.find('-');
    if (Dash == std::string::npos) return Digits(Session, 24);
    return Digits(Session.substr(0, Dash), 24) && Digits(Session.substr(Dash + 1), 12);
}

// Whether Next started after Current. Both must be valid. Local IDs order by text of equal length. SITL IDs order by
// the number before the dash, so another process ID alone is a different session but not a newer one.
inline bool NewerSessionId(const std::string& Next, const std::string& Current)
{
    const std::size_t NextDash = Next.find('-');
    const std::size_t CurrentDash = Current.find('-');
    if ((NextDash == std::string::npos) != (CurrentDash == std::string::npos)) return false;
    if (NextDash == std::string::npos) return Next.size() == Current.size() && Next > Current;
    const auto Number = [](const std::string& Text, std::size_t End)
    {
        const std::size_t Start = Text.find_first_not_of('0');
        return Start < End ? Text.substr(Start, End - Start) : std::string();
    };
    const std::string Left = Number(Next, NextDash);
    const std::string Right = Number(Current, CurrentDash);
    return Left.size() != Right.size() ? Left.size() > Right.size() : Left > Right;
}

// ---------------------------------------------------------------------------------------------
// Framing

class FLineFramer
{
public:
    // Appends every complete line without its newline. Returns false once a line is too long.
    // Lines completed before the long one are still delivered.
    bool Push(const char* Data, std::size_t Size, std::vector<std::string>& Lines)
    {
        while (Size > 0 && !bOversize)
        {
            const void* Newline = std::memchr(Data, '\n', Size);
            const std::size_t Count = Newline ? static_cast<std::size_t>(static_cast<const char*>(Newline) - Data) : Size;
            if (Pending.size() + Count >= MaxLineBytes)
            {
                bOversize = true;
                Pending.clear();
                break;
            }
            Pending.append(Data, Count);
            if (!Newline) break;
            Lines.push_back(std::move(Pending));
            Pending.clear();
            Data += Count + 1;
            Size -= Count + 1;
        }
        return !bOversize;
    }

    void Reset()
    {
        Pending.clear();
        bOversize = false;
    }

private:
    std::string Pending;
    bool bOversize = false;
};

// Engine text conversion replaces malformed bytes silently, so check them first.
inline bool ValidUtf8(const std::string& Text)
{
    for (std::size_t Index = 0; Index < Text.size();)
    {
        const std::uint32_t Lead = static_cast<unsigned char>(Text[Index++]);
        if (Lead < 0x80)
        {
            if (Lead < 0x20 && Lead != '\t' && Lead != '\r') return false;
            continue;
        }
        const int Extra = Lead >= 0xc2 && Lead <= 0xdf ? 1 : (Lead & 0xf0) == 0xe0 ? 2 : Lead >= 0xf0 && Lead <= 0xf4 ? 3 : 0;
        if (Extra == 0 || Text.size() - Index < static_cast<std::size_t>(Extra)) return false;
        std::uint32_t Code = Lead & (0x3fu >> Extra);
        for (int Count = 0; Count < Extra; ++Count)
        {
            const std::uint32_t Next = static_cast<unsigned char>(Text[Index++]);
            if ((Next & 0xc0) != 0x80) return false;
            Code = (Code << 6) | (Next & 0x3f);
        }
        if ((Extra == 2 && Code < 0x800) || (Extra == 3 && Code < 0x10000)
            || Code > 0x10ffff || (Code >= 0xd800 && Code <= 0xdfff)) return false;
    }
    return true;
}

// ---------------------------------------------------------------------------------------------
// Collider digest input

enum class EShape { Box, Cylinder, Hull };

struct FCollider
{
    EShape Shape = EShape::Box;
    std::array<double, 3> Center{};
    std::array<double, 4> Quaternion{}; // x, y, z, w
    std::array<double, 3> HalfExtents{};
    double Radius = 0;
    double Height = 0;
    std::vector<std::array<double, 3>> Points;
};

inline bool Quantize(double Value, double Scale, std::int64_t& Out)
{
    if (!IsFiniteBits(Value) || std::fabs(Value) > 9007199254740992.0 / Scale) return false;
    // The store stops a compiler from fusing the multiplication and addition.
    const volatile double Scaled = Value * Scale;
    Out = static_cast<std::int64_t>(std::floor(Scaled + 0.5));
    return true;
}

// The text to hash with SHA-1. Returns false for a value that cannot be represented.
inline bool ColliderDigestText(const std::vector<FCollider>& Colliders, std::string& Out)
{
    std::vector<std::string> Lines;
    Lines.reserve(Colliders.size());
    for (const FCollider& Collider : Colliders)
    {
        std::string Line = Collider.Shape == EShape::Box ? "box" : Collider.Shape == EShape::Cylinder ? "cylinder" : "hull";
        const auto AddLength = [&Line](double Value)
        {
            std::int64_t Integer = 0;
            if (!Quantize(Value, 10000.0, Integer)) return false;
            Line += '|';
            Line += std::to_string(Integer);
            return true;
        };
        for (double Value : Collider.Center)
        {
            if (!AddLength(Value)) return false;
        }

        std::array<std::int64_t, 4> Rotation{};
        for (std::size_t Index = 0; Index < 4; ++Index)
        {
            if (!Quantize(Collider.Quaternion[Index], 1000000.0, Rotation[Index])) return false;
        }
        // Stored as x, y, z, w; the sign rule reads w, z, y, x.
        const auto Leading = std::find_if(Rotation.rbegin(), Rotation.rend(), [](std::int64_t Value) { return Value != 0; });
        const std::int64_t Sign = Leading != Rotation.rend() && *Leading < 0 ? -1 : 1;
        for (std::int64_t Value : Rotation)
        {
            Line += '|';
            Line += std::to_string(Value * Sign);
        }

        if (Collider.Shape == EShape::Box)
        {
            for (double Value : Collider.HalfExtents)
            {
                if (!AddLength(Value)) return false;
            }
        }
        else if (Collider.Shape == EShape::Cylinder)
        {
            if (!AddLength(Collider.Radius) || !AddLength(Collider.Height)) return false;
        }
        else
        {
            Line += '|';
            Line += std::to_string(Collider.Points.size());
            for (const std::array<double, 3>& Point : Collider.Points)
            {
                for (double Value : Point)
                {
                    if (!AddLength(Value)) return false;
                }
            }
        }
        Lines.push_back(std::move(Line));
    }
    std::sort(Lines.begin(), Lines.end());
    Out.clear();
    for (std::size_t Index = 0; Index < Lines.size(); ++Index)
    {
        if (Index > 0) Out += '\n';
        Out += Lines[Index];
    }
    return true;
}

// ---------------------------------------------------------------------------------------------
// Placement check

// A box, or a cylinder along local Z, in map_enu metres.
struct FPlacement
{
    bool bCylinder = false;
    std::array<double, 3> Center{};
    std::array<double, 4> Quaternion{0, 0, 0, 1}; // x, y, z, w
    std::array<double, 3> Half{};
};

// Undoes the Y reflection and the centimetre scale of a component's world transform.
inline FPlacement PlacementFromUnreal(bool bCylinder, const std::array<double, 3>& CenterCm,
    const std::array<double, 4>& Quaternion, const std::array<double, 3>& HalfCm)
{
    FPlacement Result;
    Result.bCylinder = bCylinder;
    Result.Center = {CenterCm[0] / 100, -CenterCm[1] / 100, CenterCm[2] / 100};
    Result.Quaternion = {-Quaternion[0], Quaternion[1], -Quaternion[2], Quaternion[3]};
    Result.Half = {std::fabs(HalfCm[0]) / 100, std::fabs(HalfCm[1]) / 100, std::fabs(HalfCm[2]) / 100};
    return Result;
}

// Offset from the centre, in map axes, of a point given in the shape's local axes. Returns false for unusable numbers.
inline bool WorldOffset(const FPlacement& Shape, const std::array<double, 3>& Local, std::array<double, 3>& Out)
{
    double Norm = 0;
    for (double Value : Shape.Quaternion) Norm += Value * Value;
    if (!IsFiniteBits(Norm) || Norm < 1e-12) return false;
    const double X = Shape.Quaternion[0], Y = Shape.Quaternion[1], Z = Shape.Quaternion[2], W = Shape.Quaternion[3];
    const double S = 2 / Norm;
    const double Rows[3][3] = {
        {1 - S * (Y * Y + Z * Z), S * (X * Y - Z * W), S * (X * Z + Y * W)},
        {S * (X * Y + Z * W), 1 - S * (X * X + Z * Z), S * (Y * Z - X * W)},
        {S * (X * Z - Y * W), S * (Y * Z + X * W), 1 - S * (X * X + Y * Y)},
    };
    for (std::size_t Axis = 0; Axis < 3; ++Axis)
    {
        Out[Axis] = Rows[Axis][0] * Local[0] + Rows[Axis][1] * Local[1] + Rows[Axis][2] * Local[2];
        if (!IsFiniteBits(Out[Axis]) || !IsFiniteBits(Shape.Center[Axis])) return false;
    }
    return true;
}

// Largest distance between matching corners of a box, or matching cap centres of a cylinder plus the
// difference in radius, in centimetres. Infinity when unusable. Corners expose a mirrored yaw, which
// leaves world-axis bounds unchanged.
inline double PlacementErrorCm(const FPlacement& Model, const FPlacement& Placed)
{
    double Largest = 0;
    for (int Corner = 0; Corner < 8; ++Corner)
    {
        const auto Local = [Corner](const FPlacement& Shape) -> std::array<double, 3>
        {
            const double Side = Shape.bCylinder ? 0.0 : 1.0;
            return {(Corner & 1 ? 1 : -1) * Side * Shape.Half[0], (Corner & 2 ? 1 : -1) * Side * Shape.Half[1],
                (Corner & 4 ? 1 : -1) * Shape.Half[2]};
        };
        std::array<double, 3> A{}, B{};
        if (!WorldOffset(Model, Local(Model), A) || !WorldOffset(Placed, Local(Placed), B))
            return std::numeric_limits<double>::infinity();
        // Subtract centres first. They are far from the origin and would cost precision.
        const double X = Placed.Center[0] - Model.Center[0] + (B[0] - A[0]);
        const double Y = Placed.Center[1] - Model.Center[1] + (B[1] - A[1]);
        const double Z = Placed.Center[2] - Model.Center[2] + (B[2] - A[2]);
        Largest = (std::max)(Largest, std::sqrt(X * X + Y * Y + Z * Z));
    }
    if (Model.bCylinder)
    {
        Largest += (std::max)(std::fabs(Placed.Half[0] - Model.Half[0]), std::fabs(Placed.Half[1] - Model.Half[1]));
    }
    return IsFiniteBits(Largest) ? Largest * 100 : std::numeric_limits<double>::infinity();
}

// ---------------------------------------------------------------------------------------------
// Messages

enum class EInbound { Invalid, Ready, WorldManifest, Snapshot, Reset, Heartbeat, Error, VideoStart, VideoRelease, VideoStop };

// Decoded and type-checked by the caller. Invalid covers bad JSON, wrong types and unknown messages.
struct FInbound
{
    EInbound Type = EInbound::Invalid;
    std::int64_t Version = 0;
    std::string SessionId;
    std::string ProjectId;
    std::string WorldId;
    std::string Frame;
    std::string Units;
    std::int64_t ObstacleCount = 0;
    std::string CollidersDigest;
    std::string Code;
    std::string Reason;
    std::int64_t Step = 0;
    double TimeS = 0;
    std::array<double, 3> PositionM{};
    std::array<double, 4> Quaternion{0, 0, 0, 1};
    // Shared video: the desktop's GPU, or the texture it no longer uses.
    std::int64_t VendorId = 0;
    std::int64_t DeviceId = 0;
    std::int64_t Stream = 0;
    std::int64_t Buffer = 0;
    std::int64_t FrameNumber = 0;
};

// Shared video. The handles are decimal numbers that are valid in the desktop's process only.
struct FVideoReady
{
    std::int64_t Stream = 0;
    std::int64_t Width = 0;
    std::int64_t Height = 0;
    std::vector<std::string> Handles;
    std::int64_t VendorId = 0;
    std::int64_t DeviceId = 0;
    std::string GpuName;
    std::string GpuLuid;
};

struct FVideoFrame
{
    std::int64_t Stream = 0;
    std::int64_t Buffer = 0;
    std::int64_t Frame = 0;
    std::int64_t Step = -1;    // Of the pose in the picture, or -1 before the first one.
    double PoseDelayMs = -1;   // Since that pose was received, or -1 when it was already in an earlier picture.
};

// The viewer never sends Snapshot. The queue rule for it is part of the protocol.
enum class EOutbound { Hello, WorldStatus, Heartbeat, Error, Snapshot, VideoReady, VideoFrame, VideoFallback };

struct FOutbound
{
    EOutbound Type = EOutbound::Heartbeat;
    bool bAccepted = false;
    std::string Code;
    std::string Reason;
    FVideoReady VideoReady;
    FVideoFrame VideoFrame;
};

class FOutboundQueue
{
public:
    // Returns false on overflow, after which the connection must close.
    bool Push(FOutbound Message)
    {
        if (Message.Type == EOutbound::Snapshot)
        {
            // Append the new one instead of replacing in place, so it cannot overtake a queued reset.
            const auto First = Items.begin() + (bFrontStarted ? 1 : 0);
            Items.erase(std::remove_if(First, Items.end(),
                [](const FOutbound& Item) { return Item.Type == EOutbound::Snapshot; }), Items.end());
        }
        if (Items.size() >= MaxQueuedMessages) return false;
        Items.push_back(std::move(Message));
        return true;
    }

    const FOutbound* Front() const { return Items.empty() ? nullptr : &Items.front(); }

    // Call before the first byte of the front message is sent. Pop it when the last byte is sent.
    void MarkFrontStarted() { bFrontStarted = !Items.empty(); }

    void PopFront()
    {
        if (!Items.empty()) Items.pop_front();
        bFrontStarted = false;
    }

    void Clear()
    {
        Items.clear();
        bFrontStarted = false;
    }

    std::size_t Size() const { return Items.size(); }

private:
    std::deque<FOutbound> Items;
    bool bFrontStarted = false;
};

// ---------------------------------------------------------------------------------------------
// Viewer session

struct FViewerConfig
{
    std::string Token;
    std::string ProjectId;
    std::string WorldId;
    std::string Frame = "map_enu";
    std::string Units = "m";
    std::int64_t ObstacleCount = 0;
    std::string CollidersDigest; // Empty when the model has no usable collider list. Never matches.
    std::string Level;           // Empty for procedural collision geometry.
    bool bPlacementMeasured = false;
    double PlacementErrorCm = 0;
    bool bSharedVideo = false;   // Launched with -BlazeVideo=shared. Without it no video message is sent or accepted.
};

enum class EViewerState { Waiting, Connecting, AwaitReady, AwaitManifest, Active, Closing, Stopped };

// What the caller must do with the message it just passed in.
enum class EEffect { None, SessionChanged, ApplySnapshot, Video };

inline bool IsFinalCode(const std::string& Code)
{
    return Code == "unsupported-version" || Code == "bad-token" || Code == "world-mismatch";
}

// The caller owns the socket:
//   ShouldConnect -> open a socket, OnConnecting, then OnConnected or OnDisconnected
//   every frame   -> Receive for each line, then Tick, then send from Queue
//   ShouldClose   -> close the socket, OnDisconnected
class FViewerSession
{
public:
    explicit FViewerSession(FViewerConfig InConfig) : Config(std::move(InConfig)) {}

    const FViewerConfig& GetConfig() const { return Config; }
    EViewerState GetState() const { return State; }
    const std::string& GetSessionId() const { return SessionId; }
    const std::string& GetCloseCode() const { return CloseCode; }
    const std::string& GetCloseReason() const { return CloseReason; }
    FOutboundQueue& GetQueue() { return Queue; }

    bool ShouldConnect(double Now) const { return State == EViewerState::Waiting && Now >= RetryAt; }

    void OnConnecting(double Now)
    {
        State = EViewerState::Connecting;
        StateSince = Now;
        Queue.Clear();
        CloseCode.clear();
        CloseReason.clear();
        bAbort = false;
    }

    void OnConnected(double Now)
    {
        if (State != EViewerState::Connecting) return;
        State = EViewerState::AwaitReady;
        LastReceived = Now;
        NextHeartbeat = Now + HeartbeatPeriodS;
        Send({EOutbound::Hello, false, {}, {}}, Now);
    }

    // The socket is gone, whoever closed it.
    void OnDisconnected(double Now)
    {
        if (State == EViewerState::Stopped) return;
        Queue.Clear();
        State = IsFinalCode(CloseCode) ? EViewerState::Stopped : EViewerState::Waiting;
        RetryAt = Now + ReconnectDelayS;
    }

    // Closing leaves CloseGraceS to flush the error message.
    bool ShouldClose(double Now) const
    {
        return State == EViewerState::Closing && (bAbort || Now >= StateSince + CloseGraceS);
    }

    // Call after Receive, so that a long frame does not count messages that already arrived as silence.
    void Tick(double Now)
    {
        if (State == EViewerState::Connecting)
        {
            if (Now >= StateSince + ConnectTimeoutS) Abort("timeout", "no connection to the desktop", Now);
            return;
        }
        if (!IsOpen()) return;
        if (Now >= LastReceived + SilenceTimeoutS)
        {
            Fail("timeout", "no message for 5 s", Now);
            return;
        }
        if (Now >= NextHeartbeat)
        {
            NextHeartbeat = Now + HeartbeatPeriodS;
            Send({EOutbound::Heartbeat, false, {}, {}}, Now);
        }
    }

    EEffect Receive(const FInbound& Message, double Now)
    {
        if (!IsOpen()) return EEffect::None;
        LastReceived = Now;
        switch (Message.Type)
        {
        case EInbound::Heartbeat:
            return EEffect::None;
        case EInbound::Error:
            Abort(Message.Code, Message.Reason, Now);
            return EEffect::None;
        case EInbound::Ready:
            return ReceiveReady(Message, Now);
        case EInbound::WorldManifest:
            ReceiveManifest(Message, Now);
            return EEffect::None;
        case EInbound::Reset:
            // Also taken before the world check, in case a flight restarts during the handshake.
            if (State == EViewerState::AwaitReady || !ValidSessionId(Message.SessionId)) break;
            if (!NewerSessionId(Message.SessionId, SessionId))
            {
                Fail("stale-session", "reset does not advance sessionId", Now);
                return EEffect::None;
            }
            SetSession(Message.SessionId);
            return EEffect::SessionChanged;
        case EInbound::Snapshot:
            if (State != EViewerState::Active || !ValidSessionId(Message.SessionId) || Message.Step < 0) break;
            if (Message.SessionId != SessionId)
            {
                Fail("stale-session", "snapshot sessionId is not the current session", Now);
                return EEffect::None;
            }
            // An equal step applies. A UDP pose may already have shown a later one.
            if (Message.Step < LastStep) return EEffect::None;
            LastStep = Message.Step;
            return EEffect::ApplySnapshot;
        case EInbound::VideoStart:
        case EInbound::VideoRelease:
        case EInbound::VideoStop:
            // Only a desktop whose world was accepted may ask for pictures.
            if (!Config.bSharedVideo || State != EViewerState::Active) break;
            return EEffect::Video;
        case EInbound::Invalid:
            break;
        }
        Fail("bad-message", "invalid or unexpected message", Now);
        return EEffect::None;
    }

    // Decides whether a UDP pose may be shown, and remembers its step if so.
    bool AcceptPose(const std::string& PoseSession, std::int64_t Step)
    {
        if (State != EViewerState::Active || PoseSession != SessionId || Step <= LastStep) return false;
        LastStep = Step;
        return true;
    }

    // Queues a shared video message. False when the desktop may not receive it now.
    bool SendVideo(FOutbound Message, double Now)
    {
        if (!Config.bSharedVideo || State != EViewerState::Active) return false;
        Send(std::move(Message), Now);
        return State == EViewerState::Active;
    }

    bool HasReportablePlacement() const { return Config.bPlacementMeasured && IsFiniteBits(Config.PlacementErrorCm); }

private:
    bool IsOpen() const
    {
        return State == EViewerState::AwaitReady || State == EViewerState::AwaitManifest || State == EViewerState::Active;
    }

    void SetSession(const std::string& Session)
    {
        SessionId = Session;
        LastStep = -1;
    }

    EEffect ReceiveReady(const FInbound& Message, double Now)
    {
        if (State != EViewerState::AwaitReady)
        {
            Fail("bad-message", "unexpected ready", Now);
            return EEffect::None;
        }
        if (Message.Version != ProtocolVersion)
        {
            Fail("unsupported-version", "the viewer supports protocolVersion 2", Now);
            return EEffect::None;
        }
        if (!ValidSessionId(Message.SessionId))
        {
            Fail("bad-message", "invalid sessionId", Now);
            return EEffect::None;
        }
        if (Message.ProjectId != Config.ProjectId)
        {
            Fail("world-mismatch", "projectId differs from the loaded model", Now);
            return EEffect::None;
        }
        // The same session continues when only the connection was lost.
        if (!SessionId.empty() && Message.SessionId != SessionId && !NewerSessionId(Message.SessionId, SessionId))
        {
            Fail("stale-session", "ready has an older sessionId", Now);
            return EEffect::None;
        }
        State = EViewerState::AwaitManifest;
        if (Message.SessionId == SessionId) return EEffect::None;
        SetSession(Message.SessionId);
        return EEffect::SessionChanged;
    }

    void ReceiveManifest(const FInbound& Message, double Now)
    {
        if (State != EViewerState::AwaitManifest)
        {
            Fail("bad-message", "unexpected worldManifest", Now);
            return;
        }
        // Received text is not repeated in the reason, which keeps the reply inside the line limit.
        std::string Difference;
        if (Message.WorldId != Config.WorldId) Difference = "worldId differs from the loaded model";
        else if (Message.Frame != Config.Frame) Difference = "frame differs from the loaded model";
        else if (Message.Units != Config.Units) Difference = "units differs from the loaded model";
        else if (Message.ObstacleCount != Config.ObstacleCount) Difference = "obstacleCount differs from the loaded model";
        else if (Config.CollidersDigest.empty() || Message.CollidersDigest != Config.CollidersDigest)
            Difference = "collidersDigest differs from the loaded model";
        else if (Config.bPlacementMeasured
            && (!IsFiniteBits(Config.PlacementErrorCm) || Config.PlacementErrorCm > MaxPlacementErrorCm))
            Difference = "maxPlacementErrorCm is above 2 cm";

        State = EViewerState::Active;
        Send({EOutbound::WorldStatus, Difference.empty(), {}, Difference}, Now);
        if (!Difference.empty()) Fail("world-mismatch", Difference, Now);
    }

    void Send(FOutbound Message, double Now)
    {
        if (!Queue.Push(std::move(Message))) Abort("", "outbound queue overflow", Now);
    }

    // Closes at once, without an error message.
    void Abort(const std::string& Code, const std::string& Reason, double Now)
    {
        CloseCode = Code;
        CloseReason = Reason;
        State = EViewerState::Closing;
        StateSince = Now;
        bAbort = true;
    }

    // Queues an error message and closes after it was sent.
    void Fail(const std::string& Code, const std::string& Reason, double Now)
    {
        if (State == EViewerState::Closing) return;
        CloseCode = Code;
        CloseReason = Reason;
        State = EViewerState::Closing;
        StateSince = Now;
        bAbort = !Queue.Push({EOutbound::Error, false, Code, Reason});
    }

    FViewerConfig Config;
    FOutboundQueue Queue;
    EViewerState State = EViewerState::Waiting;
    std::string SessionId;
    std::string CloseCode;
    std::string CloseReason;
    std::int64_t LastStep = -1;
    double RetryAt = -std::numeric_limits<double>::infinity();
    double StateSince = 0;
    double LastReceived = 0;
    double NextHeartbeat = 0;
    bool bAbort = false;
};
}
