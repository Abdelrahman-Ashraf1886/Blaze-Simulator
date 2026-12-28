// Tests for unreal-renderer/Source/BlazeUnreal/BlazeControlCore.h. Run by test_control_core.py.
//   control_core_test            runs every test
//   control_core_test digest     reads colliders from standard input and prints the digest text

#include "BlazeControlCore.h"
#include "BlazeCampusPath.h"

#include <iostream>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using namespace BlazeControl;

namespace
{
int Failures = 0;

#define CHECK(Condition) \
    do \
    { \
        if (!(Condition)) \
        { \
            ++Failures; \
            std::cout << "  line " << __LINE__ << ": " << #Condition << '\n'; \
        } \
    } while (false)

const std::string S1 = "00000000000000000010";
const std::string S2 = "00000000000000000011";

FViewerConfig Config()
{
    FViewerConfig Result;
    Result.Token = "0123456789abcdef0123456789abcdef";
    Result.ProjectId = "project";
    Result.WorldId = "alamein";
    Result.ObstacleCount = 1240;
    Result.CollidersDigest = "0688de3c91f1de93fd65b3f37a2929fbfe35729e";
    Result.bPlacementMeasured = true;
    Result.PlacementErrorCm = 0.01;
    return Result;
}

FInbound Of(EInbound Type, const std::string& Session = {}, std::int64_t Step = 0)
{
    FInbound Message;
    Message.Type = Type;
    Message.SessionId = Session;
    Message.Step = Step;
    return Message;
}

FInbound Ready(const std::string& Session = S1)
{
    FInbound Message = Of(EInbound::Ready, Session);
    Message.Version = 2;
    Message.ProjectId = "project";
    return Message;
}

FInbound Manifest()
{
    const FViewerConfig Model = Config();
    FInbound Message = Of(EInbound::WorldManifest);
    Message.WorldId = Model.WorldId;
    Message.Frame = "map_enu";
    Message.Units = "m";
    Message.ObstacleCount = Model.ObstacleCount;
    Message.CollidersDigest = Model.CollidersDigest;
    return Message;
}

FInbound PeerError(const std::string& Code)
{
    FInbound Message = Of(EInbound::Error);
    Message.Code = Code;
    return Message;
}

std::vector<FOutbound> Drain(FViewerSession& Session)
{
    std::vector<FOutbound> Result;
    while (const FOutbound* Front = Session.GetQueue().Front())
    {
        Result.push_back(*Front);
        Session.GetQueue().PopFront();
    }
    return Result;
}

void Connect(FViewerSession& Session, double Now)
{
    Session.OnConnecting(Now);
    Session.OnConnected(Now);
}

void Activate(FViewerSession& Session, double Now, const std::string& Id = S1)
{
    Connect(Session, Now);
    Session.Receive(Ready(Id), Now);
    Session.Receive(Manifest(), Now);
    Drain(Session);
}

bool ClosesWith(FViewerSession& Session, const std::string& Code)
{
    const std::vector<FOutbound> Sent = Drain(Session);
    return Session.GetState() == EViewerState::Closing && Session.GetCloseCode() == Code
        && !Sent.empty() && Sent.back().Type == EOutbound::Error && Sent.back().Code == Code;
}

void TestArguments()
{
    std::uint16_t Port = 0;
    CHECK(ParseEndpoint("127.0.0.1:65535", Port) && Port == 65535);
    for (const char* Bad : {"", "127.0.0.1", "127.0.0.1:", "127.0.0.1:0", "127.0.0.1:65536", "127.0.0.1:80x", "127.0.0.1:-1",
        "localhost:80", "0.0.0.0:80", "127.0.0.2:80", "10.0.0.1:80", "127.0.0.1:080", "127.0.0.1:123456"})
        CHECK(!ParseEndpoint(Bad, Port));
    CHECK(ValidToken(Config().Token));
    CHECK(!ValidToken(""));
    CHECK(!ValidToken("0123456789ABCDEF0123456789ABCDEF"));
    CHECK(!ValidToken(Config().Token + "0"));
}

void TestFraming()
{
    FLineFramer Framer;
    std::vector<std::string> Lines;
    CHECK(Framer.Push("{\"a", 3, Lines) && Lines.empty());
    CHECK(Framer.Push("\":1}\n{}\n\n{\"b", 12, Lines));
    CHECK((Lines == std::vector<std::string>{"{\"a\":1}", "{}", ""}));
    Lines.clear();
    CHECK(Framer.Push("\"}\n", 3, Lines) && Lines.size() == 1 && Lines[0] == "{\"b\"}");

    // 65,535 bytes and the newline fit, in one piece or byte by byte.
    const std::string Longest(MaxLineBytes - 1, 'x');
    const std::string Fits = Longest + "\n";
    Lines.clear();
    CHECK(Framer.Push(Fits.data(), Fits.size(), Lines) && Lines.size() == 1 && Lines[0] == Longest);
    Lines.clear();
    bool bFits = true;
    for (const char& Byte : Fits) bFits = Framer.Push(&Byte, 1, Lines) && bFits;
    CHECK(bFits && Lines.size() == 1 && Lines[0] == Longest);

    // One more byte does not, even before its newline arrives. Earlier lines survive.
    Lines.clear();
    const std::string Oversize = "{}\n" + Longest + "x";
    CHECK(!Framer.Push(Oversize.data(), Oversize.size(), Lines) && Lines.size() == 1);
    CHECK(!Framer.Push("\n{}\n", 4, Lines) && Lines.size() == 1);
    Framer.Reset();
    CHECK(Framer.Push("{}\n", 3, Lines) && Lines.size() == 2);
}

void TestUtf8()
{
    CHECK(ValidUtf8("plain\t\r"));
    CHECK(ValidUtf8("\xc3\xa9 \xe2\x82\xac \xf0\x9f\x9a\x81"));
    for (const char* Bad : {"\x80", "\xc0\xaf", "\xc3", "\xe0\x80\x80", "\xed\xa0\x80", "\xf4\x90\x80\x80", "\xf5\x80\x80\x80", "\x01"})
        CHECK(!ValidUtf8(Bad));
    CHECK(!ValidUtf8(std::string(1, '\0')));
}

void TestQueue()
{
    FOutboundQueue Queue;
    CHECK(Queue.Push({EOutbound::Snapshot, false, "", "first"}));
    CHECK(Queue.Push({EOutbound::Error, false, "", "reset"}));
    CHECK(Queue.Push({EOutbound::Snapshot, false, "", "second"}));
    // The newer snapshot stays behind the message that was queued between the two.
    CHECK(Queue.Size() == 2 && Queue.Front()->Reason == "reset");
    Queue.PopFront();
    CHECK(Queue.Front()->Reason == "second");

    // A snapshot that is partly on the wire must finish.
    Queue.MarkFrontStarted();
    CHECK(Queue.Push({EOutbound::Snapshot, false, "", "third"}));
    CHECK(Queue.Push({EOutbound::Snapshot, false, "", "fourth"}));
    CHECK(Queue.Size() == 2 && Queue.Front()->Reason == "second");
    Queue.PopFront();
    CHECK(Queue.Front()->Reason == "fourth");

    while (Queue.Size() < MaxQueuedMessages) CHECK(Queue.Push({}));
    static_assert(MaxQueuedMessages == 64 && MaxLineBytes == 65536, "PROTOCOL.md limits");
    CHECK(Queue.Push({EOutbound::Snapshot, false, "", "fifth"}));
    CHECK(!Queue.Push({}));
    CHECK(Queue.Size() == 64);
}

void TestHandshake()
{
    FViewerSession Session(Config());
    CHECK(Session.ShouldConnect(0));
    Session.OnConnecting(0);
    CHECK(!Session.ShouldConnect(0) && Session.GetQueue().Size() == 0);
    Session.OnConnected(0.1);
    std::vector<FOutbound> Sent = Drain(Session);
    CHECK(Sent.size() == 1 && Sent[0].Type == EOutbound::Hello);
    CHECK(!Session.AcceptPose(S1, 1));
    CHECK(Session.Receive(Of(EInbound::Heartbeat), 0.2) == EEffect::None);
    CHECK(Session.Receive(Ready(), 0.2) == EEffect::SessionChanged && Session.GetSessionId() == S1);
    CHECK(!Session.AcceptPose(S1, 1));
    CHECK(Session.Receive(Manifest(), 0.3) == EEffect::None);
    Sent = Drain(Session);
    CHECK(Sent.size() == 1 && Sent[0].Type == EOutbound::WorldStatus && Sent[0].bAccepted && Sent[0].Reason.empty());
    CHECK(Session.GetState() == EViewerState::Active && Session.HasReportablePlacement());
}

void TestRefusals()
{
    {
        FViewerSession Session(Config());
        Connect(Session, 0);
        FInbound Message = Ready();
        Message.Version = 3;
        Session.Receive(Message, 0);
        CHECK(ClosesWith(Session, "unsupported-version"));
        Session.OnDisconnected(0);
        CHECK(Session.GetState() == EViewerState::Stopped && !Session.ShouldConnect(1e9));
    }
    {
        // The desktop checks the token. The viewer must not retry a refused one.
        FViewerSession Session(Config());
        Connect(Session, 0);
        Session.Receive(PeerError("bad-token"), 0);
        CHECK(Session.ShouldClose(0));
        Session.OnDisconnected(0);
        CHECK(Session.GetState() == EViewerState::Stopped);
    }
    {
        FViewerSession Session(Config());
        Connect(Session, 0);
        FInbound Message = Ready();
        Message.ProjectId = "other";
        Session.Receive(Message, 0);
        CHECK(ClosesWith(Session, "world-mismatch"));
    }

    const auto Refuses = [](const FViewerConfig& Model, const FInbound& Message, const std::string& Field)
    {
        FViewerSession Session(Model);
        Connect(Session, 0);
        Session.Receive(Ready(), 0);
        Drain(Session);
        Session.Receive(Message, 0);
        const std::vector<FOutbound> Sent = Drain(Session);
        const bool bSent = Sent.size() == 2 && Sent[0].Type == EOutbound::WorldStatus && !Sent[0].bAccepted
            && Sent[0].Reason.compare(0, Field.size(), Field) == 0
            && Sent[1].Type == EOutbound::Error && Sent[1].Code == "world-mismatch";
        const bool bGated = !Session.AcceptPose(S1, 1) && Session.Receive(Of(EInbound::Snapshot, S1, 1), 0) == EEffect::None;
        Session.OnDisconnected(0);
        return bSent && bGated && Session.GetState() == EViewerState::Stopped;
    };
    FInbound Message = Manifest();
    Message.WorldId = "forest";
    CHECK(Refuses(Config(), Message, "worldId"));
    Message = Manifest();
    Message.Frame = "map_ned";
    CHECK(Refuses(Config(), Message, "frame"));
    Message = Manifest();
    Message.Units = "cm";
    CHECK(Refuses(Config(), Message, "units"));
    Message = Manifest();
    Message.ObstacleCount = 1239;
    CHECK(Refuses(Config(), Message, "obstacleCount"));
    Message = Manifest();
    Message.CollidersDigest[0] = '1';
    CHECK(Refuses(Config(), Message, "collidersDigest"));

    // A model without a usable collider list never matches, not even an empty digest.
    FViewerConfig Model = Config();
    Model.CollidersDigest.clear();
    Message = Manifest();
    Message.CollidersDigest.clear();
    CHECK(Refuses(Model, Message, "collidersDigest"));

    Model = Config();
    Model.PlacementErrorCm = 2.001;
    CHECK(Refuses(Model, Manifest(), "maxPlacementErrorCm"));
    Model.PlacementErrorCm = std::numeric_limits<double>::infinity();
    CHECK(Refuses(Model, Manifest(), "maxPlacementErrorCm") && !FViewerSession(Model).HasReportablePlacement());
    for (const bool bMeasured : {true, false})
    {
        Model.bPlacementMeasured = bMeasured;
        Model.PlacementErrorCm = bMeasured ? 2.0 : 100.0;
        FViewerSession Session(Model);
        Activate(Session, 0);
        CHECK(Session.GetState() == EViewerState::Active && Session.HasReportablePlacement() == bMeasured);
    }
}

void TestSitlSessions()
{
    using BlazeControl::NewerSessionId;
    using BlazeControl::ValidSessionId;
    const std::string Flight = "1700000000000000-42";
    const std::string SameStart = "1700000000000000-43";
    const std::string Later = "1700000000000001-7";
    CHECK(ValidSessionId(Flight) && ValidSessionId(S1) && ValidSessionId("123456789012345678901234-123456789012"));
    for (const char* Bad : {"", "-1", "1-", "1-2-3", "a-1", "1234567890123456789012345", "1-1234567890123"})
    {
        CHECK(!ValidSessionId(Bad));
    }
    CHECK(NewerSessionId(Later, Flight) && !NewerSessionId(Flight, Later));
    CHECK(NewerSessionId("10-1", "9-999") && !NewerSessionId("010-1", "10-2"));
    CHECK(!NewerSessionId(SameStart, Flight) && !NewerSessionId(Flight, SameStart));
    CHECK(!NewerSessionId(Later, S1) && !NewerSessionId(S2, Flight));

    FViewerSession Session(Config());
    Activate(Session, 0, Flight);
    CHECK(Session.GetState() == EViewerState::Active && Session.AcceptPose(Flight, 5));
    CHECK(!Session.AcceptPose(SameStart, 6));
    CHECK(Session.Receive(Of(EInbound::Reset, Later), 0) == EEffect::SessionChanged && Session.AcceptPose(Later, 0));
    CHECK(Session.Receive(Of(EInbound::Reset, Flight), 0) == EEffect::None && ClosesWith(Session, "stale-session"));

    FViewerSession Other(Config());
    Activate(Other, 0, Flight);
    Other.OnDisconnected(1);
    Connect(Other, 3);
    CHECK(Other.Receive(Ready(SameStart), 3) == EEffect::None && ClosesWith(Other, "stale-session"));
}

void TestMessageOrder()
{
    const auto After = [](int Steps, const FInbound& Message, const std::string& Code)
    {
        FViewerSession Session(Config());
        Connect(Session, 0);
        if (Steps > 0) Session.Receive(Ready(), 0);
        if (Steps > 1) Session.Receive(Manifest(), 0);
        Session.Receive(Message, 0);
        const bool bClosed = ClosesWith(Session, Code);
        Session.OnDisconnected(0);
        return bClosed && Session.GetState() == EViewerState::Waiting;
    };
    CHECK(After(0, Manifest(), "bad-message"));
    CHECK(After(0, Of(EInbound::Reset, S2), "bad-message"));
    CHECK(After(0, Ready("12x"), "bad-message"));
    CHECK(After(1, Of(EInbound::Snapshot, S1), "bad-message"));
    CHECK(After(1, Ready(), "bad-message"));
    CHECK(After(2, Ready(S2), "bad-message"));
    CHECK(After(2, Manifest(), "bad-message"));
    CHECK(After(2, FInbound(), "bad-message"));
    CHECK(After(2, Of(EInbound::Reset, S1), "stale-session"));
    CHECK(After(2, Of(EInbound::Reset, "9"), "stale-session"));
    CHECK(After(2, Of(EInbound::Reset, "99999999999999999999-1"), "stale-session"));
    CHECK(After(2, Of(EInbound::Snapshot, S2), "stale-session"));
    TestSitlSessions();
}

void TestResetAndSnapshots()
{
    FViewerSession Session(Config());
    Activate(Session, 0);
    CHECK(Session.AcceptPose(S1, 5));
    CHECK(!Session.AcceptPose(S1, 5));
    CHECK(!Session.AcceptPose(S1, 4));
    CHECK(Session.Receive(Of(EInbound::Snapshot, S1, 5), 0) == EEffect::ApplySnapshot);
    CHECK(Session.Receive(Of(EInbound::Snapshot, S1, 5), 0) == EEffect::ApplySnapshot);
    // Late, but valid: UDP already showed step 5.
    CHECK(Session.Receive(Of(EInbound::Snapshot, S1, 3), 0) == EEffect::None);
    CHECK(Session.GetState() == EViewerState::Active && !Session.AcceptPose(S1, 5) && Session.AcceptPose(S1, 6));

    // UDP for the new flight can arrive before the reset.
    CHECK(!Session.AcceptPose(S2, 0));
    CHECK(Session.Receive(Of(EInbound::Reset, S2), 0) == EEffect::SessionChanged && Session.GetSessionId() == S2);
    CHECK(!Session.AcceptPose(S1, 7));
    CHECK(Session.AcceptPose(S2, 0));
    CHECK(Session.Receive(Of(EInbound::Snapshot, S2, 0), 0) == EEffect::ApplySnapshot);
    CHECK(Session.Receive(Of(EInbound::Snapshot, S1, 9), 0) == EEffect::None);
    CHECK(ClosesWith(Session, "stale-session"));
}

void TestReconnect()
{
    FViewerSession Session(Config());
    Activate(Session, 0);
    CHECK(Session.AcceptPose(S1, 5));
    Session.OnDisconnected(10);
    CHECK(!Session.AcceptPose(S1, 6));
    CHECK(!Session.ShouldConnect(10.99) && Session.ShouldConnect(11));
    Connect(Session, 11);
    CHECK(Session.GetQueue().Size() == 1 && Session.GetQueue().Front()->Type == EOutbound::Hello);
    CHECK(!Session.AcceptPose(S1, 6));
    // The same flight continues, so its displayed step still counts.
    CHECK(Session.Receive(Ready(S1), 11) == EEffect::None);
    CHECK(!Session.AcceptPose(S1, 6));
    Session.Receive(Manifest(), 11);
    CHECK(!Session.AcceptPose(S1, 5));
    CHECK(Session.Receive(Of(EInbound::Snapshot, S1, 5), 11) == EEffect::ApplySnapshot);
    CHECK(Session.AcceptPose(S1, 6));

    // A flight restarted while the connection was down.
    Session.OnDisconnected(20);
    Connect(Session, 21);
    CHECK(Session.Receive(Ready(S2), 21) == EEffect::SessionChanged);
    Session.Receive(Manifest(), 21);
    CHECK(!Session.AcceptPose(S1, 100) && Session.AcceptPose(S2, 0));

    Session.OnDisconnected(30);
    Connect(Session, 31);
    Session.Receive(Ready(S1), 31);
    CHECK(ClosesWith(Session, "stale-session"));
}

void TestTimeouts()
{
    FViewerSession Session(Config());
    Session.OnConnecting(100);
    Session.Tick(104.9);
    CHECK(!Session.ShouldClose(104.9));
    Session.Tick(105);
    CHECK(Session.ShouldClose(105));
    Session.OnDisconnected(105);
    CHECK(Session.ShouldConnect(106));

    // Heartbeats go out every second, also before ready.
    Connect(Session, 200);
    Drain(Session);
    Session.Tick(200.9);
    CHECK(Session.GetQueue().Size() == 0);
    Session.Tick(201);
    Session.Tick(201.5);
    CHECK(Session.GetQueue().Size() == 1 && Session.GetQueue().Front()->Type == EOutbound::Heartbeat);
    Session.Tick(202);
    CHECK(Session.GetQueue().Size() == 2);
    Session.Tick(204.99);
    CHECK(Session.GetState() == EViewerState::AwaitReady);
    Session.Tick(205);
    CHECK(ClosesWith(Session, "timeout"));
    // The error gets a second to leave.
    CHECK(!Session.ShouldClose(205.9) && Session.ShouldClose(206));
    Session.OnDisconnected(206);
    CHECK(Session.GetState() == EViewerState::Waiting);

    // Any message counts as life. A long frame is fine when its messages are read first.
    Activate(Session, 300);
    Session.Receive(Of(EInbound::Heartbeat), 304);
    Session.Tick(308.9);
    CHECK(Session.GetState() == EViewerState::Active);
    Session.Receive(Of(EInbound::Heartbeat), 330);
    Session.Tick(330);
    CHECK(Session.GetState() == EViewerState::Active);

    // A peer error that is not final closes at once and retries.
    Session.Receive(PeerError("timeout"), 331);
    CHECK(Session.ShouldClose(331));
    Session.OnDisconnected(331);
    CHECK(Session.ShouldConnect(332));
}

void TestOverflow()
{
    // The desktop keeps talking but never reads.
    FViewerSession Session(Config());
    Activate(Session, 0);
    double Now = 0;
    while (Session.GetState() == EViewerState::Active && Now < 100)
    {
        Now += 1;
        Session.Receive(Of(EInbound::Heartbeat), Now);
        Session.Tick(Now);
    }
    CHECK(Now == 65 && Session.ShouldClose(Now));
    Session.OnDisconnected(Now);
    CHECK(Session.ShouldConnect(Now + 1));
}

std::array<double, 4> Yaw(double Degrees)
{
    const double Half = Degrees * 3.14159265358979323846 / 360;
    return {0, 0, std::sin(Half), std::cos(Half)};
}

// What AddBox and AddMesh receive for a model shape: Y reflected and centimetres.
FPlacement Place(const FPlacement& Model, double YSign = -1)
{
    const std::array<double, 4>& Q = Model.Quaternion;
    return PlacementFromUnreal(Model.bCylinder, {Model.Center[0] * 100, YSign * Model.Center[1] * 100, Model.Center[2] * 100},
        {-Q[0], Q[1], -Q[2], Q[3]}, {Model.Half[0] * 100, Model.Half[1] * 100, Model.Half[2] * 100});
}

void TestPlacement()
{
    FPlacement Model;
    Model.Center = {428.986694, 105.240094, 0.115};
    Model.Quaternion = Yaw(59);
    Model.Half = {5, 0.18, 0.115};
    CHECK(PlacementErrorCm(Model, Place(Model)) < 1e-6);
    // Y reflected a second time puts the box on the other side of the X axis.
    CHECK(std::fabs(PlacementErrorCm(Model, Place(Model, 1)) - 2 * 10524.0094) < 1e-6);

    FPlacement Turned = Place(Model);
    Turned.Quaternion = Yaw(60);
    CHECK(PlacementErrorCm(Model, Turned) > MaxPlacementErrorCm);
    // A mirrored yaw keeps the same world-axis bounds, so only the corners reveal it.
    Turned.Quaternion = Yaw(-59);
    CHECK(PlacementErrorCm(Model, Turned) > 100);
    Turned.Quaternion = {0, 0, -Yaw(59)[2], -Yaw(59)[3]};
    CHECK(PlacementErrorCm(Model, Turned) < 1e-6);

    // Exactly 2 cm is allowed, in the centre and in a bound.
    FPlacement Unit;
    Unit.Half = {1, 1, 1};
    FPlacement Moved = Unit;
    Moved.Center[0] = 0.02;
    CHECK(PlacementErrorCm(Unit, Moved) <= MaxPlacementErrorCm);
    Moved.Center[0] = 0.02001;
    CHECK(PlacementErrorCm(Unit, Moved) > MaxPlacementErrorCm);
    FPlacement Grown = Unit;
    Grown.Half[2] = 1.0199;
    CHECK(PlacementErrorCm(Unit, Grown) < MaxPlacementErrorCm);
    Grown.Half[2] = 1.0201;
    CHECK(PlacementErrorCm(Unit, Grown) > MaxPlacementErrorCm);

    // A tilted cylinder. Spin about its own axis does not matter, tilt and radius do.
    FPlacement Pole;
    Pole.bCylinder = true;
    Pole.Half = {0.15, 0.15, 2.5};
    Pole.Quaternion = {0, std::sin(0.25), 0, std::cos(0.25)};
    CHECK(PlacementErrorCm(Pole, Place(Pole)) < 1e-6);
    FPlacement Leaning = Pole;
    Leaning.Quaternion = {0, -std::sin(0.25), 0, std::cos(0.25)};
    CHECK(std::fabs(PlacementErrorCm(Pole, Leaning) - 500 * std::sin(0.5)) < 1e-6);
    FPlacement Post = Pole;
    Post.Quaternion = {0, 0, 0, 1};
    FPlacement Spun = Post;
    Spun.Quaternion = Yaw(40);
    CHECK(PlacementErrorCm(Post, Spun) < 1e-6);
    Spun.Half[0] = Spun.Half[1] = 0.1701;
    CHECK(PlacementErrorCm(Post, Spun) > MaxPlacementErrorCm);

    Moved.Center[1] = std::numeric_limits<double>::quiet_NaN();
    CHECK(PlacementErrorCm(Unit, Moved) > MaxPlacementErrorCm);
    Unit.Quaternion = {0, 0, 0, 0};
    CHECK(PlacementErrorCm(Unit, Unit) > MaxPlacementErrorCm);
}

void TestCampusMotion()
{
    using namespace BlazeCampus;
    FPath Bus{{0, {10, 4, 1.775}, 1.03}, {3000, {10, 4, 1.775}, 1.03},
        {11000, {35, 4, 1.775}, 1.03}, {14000, {35, 4, 1.775}, 1.03}, {22000, {10, 4, 1.775}, 1.03}};
    CHECK(ValidLoop(Bus));
    CHECK(Sample(Bus, 2, false).PositionM[0] == 10);
    CHECK(Sample(Bus, 7, false).PositionM[0] == 22.5);
    CHECK(Sample(Bus, 12, false).PositionM[0] == 35);
    CHECK(Sample(Bus, 18, false).PositionM[0] == 22.5);
    CHECK(Sample(Bus, 22, false).PositionM[0] == 10);
    CHECK(Sample(Bus, 29, false).PositionM[0] == 22.5);
    CHECK(Sample(Bus, 0, false).PositionM[0] == 10);
    const FPath Turn{{0, {0, 0, 1}, 3.10}, {1000, {0, 2, 1}, -3.10}, {2000, {0, 0, 1}, 3.10}};
    const double Pi = std::acos(-1.0);
    CHECK(std::abs(Sample(Turn, 0.5, false).YawRad - Pi) < 1e-9);
    CHECK(std::abs(Sample(Turn, 1.5, false).YawRad + Pi) < 1e-9);
    CHECK(std::abs(Sample(Turn, 0.5, true).YawRad - Pi / 2) < 1e-9);
    CHECK(std::abs(Sample(Turn, 1, true).YawRad + Pi / 2) < 1e-9);
    // The V9 bodies: heading along the movement, kept through a pause, with speed and distance for feet and wheels.
    CHECK(std::abs(Motion(Bus, 7, 5.9).TravelM - 12.5) < 1e-9 && Motion(Bus, 7, 5.9).SpeedMps == 3.125);
    CHECK(Motion(Bus, 7, 5.9).TravelYawRad == 0 && Motion(Bus, 12, 5.9).TravelYawRad == 0 && Motion(Bus, 12, 5.9).SpeedMps == 0);
    CHECK(std::abs(Motion(Bus, 18, 5.9).TravelYawRad - Pi) < 1e-9 && std::abs(Motion(Bus, 1, 5.9).TravelYawRad - Pi) < 1e-9);
    CHECK(std::abs(Motion(Bus, 18, 5.9).TravelM - 37.5) < 1e-9 && Motion(Bus, 18, 5.9).SteerRad == 0);
    CHECK(Motion(Turn, 0.5, 5.9).SteerRad > 0.1 && Motion(Turn, 1.5, 5.9).SteerRad < -0.1);
    Bus[2].TimeMs = Bus[1].TimeMs;
    CHECK(!ValidLoop(Bus));
    Bus[2].TimeMs = 11000;
    Bus[0].PositionM[0] += 1;
    CHECK(!ValidLoop(Bus));
    Bus[0].PositionM[0] -= 1;
    Bus[1].PositionM[1] = std::numeric_limits<double>::quiet_NaN();
    CHECK(!ValidLoop(Bus));
}

void TestCampusGait()
{
    using namespace BlazeCampus;
    const double Pi = std::acos(-1.0);
    // 10 m out at 1.25 m/s, 2 s still, back, 1 s still.
    const FPath Walk{{0, {0, 0, 1}, 0}, {8000, {10, 0, 1}, 0}, {10000, {10, 0, 1}, 0}, {18000, {0, 0, 1}, 0}, {19000, {0, 0, 1}, 0}};
    CHECK(ValidLoop(Walk));
    const auto Turned = [&](double From, double To) { return std::abs(ShortTurn(From, To)); };
    // Full walk and one heading from the first step to the last.
    for (const double T : {0.0, 0.01, 4.0, 7.99}) CHECK(Gait(Walk, T).Walk == 1 && Turned(Gait(Walk, T).YawRad, 0) < 1e-9);
    for (const double T : {10.0, 10.01, 14.0, 17.99}) CHECK(Gait(Walk, T).Walk == 1 && Turned(Gait(Walk, T).YawRad, Pi) < 1e-9);
    // Fades within 0.25 s of standing, turns in the last 0.4 s of it.
    CHECK(Gait(Walk, 8.125).Walk == 0.5 && Gait(Walk, 8.25).Walk == 0 && Gait(Walk, 9.7).Walk == 0 && Gait(Walk, 9.875).Walk == 0.5);
    CHECK(Turned(Gait(Walk, 9.6).YawRad, 0) < 1e-9 && std::abs(Turned(Gait(Walk, 9.8).YawRad, 0) - Pi / 2) < 1e-9);
    // Distance goes on over the loop, so the legs do not jump there, and stands still in a stand.
    CHECK(std::abs(Gait(Walk, 4).DistanceM - 5) < 1e-9 && Gait(Walk, 8.5).DistanceM == Gait(Walk, 9.9).DistanceM);
    CHECK(std::abs(Gait(Walk, 19 + 4).DistanceM - 25) < 1e-9 && std::abs(Gait(Walk, 190).DistanceM - 200) < 1e-9);
    // The same time gives the same pose, in any order: pause, reset and slow motion.
    const FGait A = Gait(Walk, 12.345), B = Gait(Walk, 3), C = Gait(Walk, 12.345);
    CHECK(A.DistanceM == C.DistanceM && A.YawRad == C.YawRad && A.Walk == C.Walk && B.DistanceM < A.DistanceM);
    // Nothing jumps, also with corners, a reversal without a stand and a very short stand.
    const FPath Hard{{0, {0, 0, 1}, 0}, {4000, {5, 0, 1}, 0}, {8000, {5, 5, 1}, 0}, {12000, {5, 0, 1}, 0}, {12100, {5, 0, 1}, 0}, {12700, {5.75, 0, 1}, 0}, {17300, {0, 0, 1}, 0}};
    CHECK(ValidLoop(Hard));
    for (const FPath* Path : {&Walk, &Hard})
    {
        FGait Old = Gait(*Path, 0);
        for (int N = 1; N < 40000; ++N)
        {
            const FGait Now = Gait(*Path, N * 0.001);
            if (Turned(Old.YawRad, Now.YawRad) > 0.0125 || std::abs(Now.Walk - Old.Walk) > 0.035 || Now.DistanceM < Old.DistanceM || Now.DistanceM - Old.DistanceM > 0.0014)
            {
                std::cout << "jump at " << N << " ms\n";
                CHECK(false);
                break;
            }
            Old = Now;
        }
    }
    CHECK(Gait({{0, {1, 1, 1}, 0}, {1000, {1, 1, 1}, 0}}, 3.5).Walk == 0);
}

void TestDigestText()
{
    std::string Text = "x";
    CHECK(ColliderDigestText({}, Text) && Text.empty());
    FCollider Box;
    Box.Quaternion = {0, 0, 0, 1};
    Box.Center[0] = std::numeric_limits<double>::quiet_NaN();
    CHECK(!ColliderDigestText({Box}, Text));
    Box.Center[0] = 1e300;
    CHECK(!ColliderDigestText({Box}, Text));
    // -0.00005 is a tie and rounds up to zero, which has no sign.
    Box.Center = {-0.00005, -0.0, -0.00006};
    CHECK(ColliderDigestText({Box}, Text) && Text == "box|0|0|-1|0|0|0|1000000|0|0|0");
}

int PrintDigestText()
{
#ifdef _WIN32
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::vector<FCollider> Colliders;
    std::string Shape;
    while (std::cin >> Shape)
    {
        FCollider Collider;
        for (double& Value : Collider.Center) std::cin >> Value;
        for (double& Value : Collider.Quaternion) std::cin >> Value;
        if (Shape == "box")
        {
            for (double& Value : Collider.HalfExtents) std::cin >> Value;
        }
        else if (Shape == "cylinder")
        {
            Collider.Shape = EShape::Cylinder;
            std::cin >> Collider.Radius >> Collider.Height;
        }
        else
        {
            Collider.Shape = EShape::Hull;
            std::size_t Count = 0;
            std::cin >> Count;
            if (Shape != "hull" || Count > 250000) return 2;
            Collider.Points.resize(Count);
            for (std::array<double, 3>& Point : Collider.Points)
            {
                for (double& Value : Point) std::cin >> Value;
            }
        }
        if (!std::cin) return 2;
        Colliders.push_back(Collider);
    }
    std::string Text;
    if (!ColliderDigestText(Colliders, Text)) return 3;
    std::cout << Text;
    return 0;
}
}

int main(int Count, char** Arguments)
{
    if (Count > 1 && std::string(Arguments[1]) == "digest") return PrintDigestText();
    const std::pair<const char*, void (*)()> Tests[] = {
        {"arguments", TestArguments}, {"framing", TestFraming}, {"utf8", TestUtf8}, {"queue", TestQueue},
        {"handshake", TestHandshake}, {"refusals", TestRefusals}, {"message order", TestMessageOrder},
        {"reset and snapshots", TestResetAndSnapshots}, {"reconnect", TestReconnect}, {"timeouts", TestTimeouts},
        {"overflow", TestOverflow}, {"placement", TestPlacement}, {"digest text", TestDigestText},
        {"campus motion", TestCampusMotion},
        {"campus gait", TestCampusGait},
    };
    for (const auto& Test : Tests)
    {
        const int Before = Failures;
        Test.second();
        std::cout << (Failures == Before ? "ok " : "FAILED ") << Test.first << '\n';
    }
    return Failures == 0 ? 0 : 1;
}
