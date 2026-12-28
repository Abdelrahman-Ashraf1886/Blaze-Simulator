// The rules of "Shared video" in ../PROTOCOL.md. Standard library only. Run test_video_core.py.
#include "BlazeControlCore.h"

#include <cstdio>

using namespace BlazeControl;

static int Failures = 0;
#define CHECK(Condition) do { if (!(Condition)) { std::printf("line %d: %s\n", __LINE__, #Condition); ++Failures; } } while (false)

static FViewerSession Connected(bool bSharedVideo, bool bAccepted)
{
    FViewerConfig Config;
    Config.ProjectId = "project";
    Config.WorldId = "old-town";
    Config.CollidersDigest = "digest";
    Config.bSharedVideo = bSharedVideo;
    FViewerSession Session(Config);
    Session.OnConnecting(0);
    Session.OnConnected(0);
    FInbound Ready;
    Ready.Type = EInbound::Ready;
    Ready.Version = ProtocolVersion;
    Ready.SessionId = "1";
    Ready.ProjectId = "project";
    Session.Receive(Ready, 0);
    if (!bAccepted) return Session;
    FInbound World;
    World.Type = EInbound::WorldManifest;
    World.WorldId = "old-town";
    World.Frame = "map_enu";
    World.Units = "m";
    World.CollidersDigest = "digest";
    Session.Receive(World, 0);
    return Session;
}

static FInbound Of(EInbound Type)
{
    FInbound Message;
    Message.Type = Type;
    return Message;
}

int main()
{
    FOutbound Frame;
    Frame.Type = EOutbound::VideoFrame;
    for (const EInbound Type : {EInbound::VideoStart, EInbound::VideoRelease, EInbound::VideoStop})
    {
        // Without -BlazeVideo=shared these are unknown messages, as they were before.
        FViewerSession Old = Connected(false, true);
        CHECK(Old.GetState() == EViewerState::Active);
        CHECK(Old.Receive(Of(Type), 1) == EEffect::None);
        CHECK(Old.GetState() == EViewerState::Closing && Old.GetCloseCode() == "bad-message");

        // Handles never go to a desktop whose world was not accepted.
        FViewerSession Early = Connected(true, false);
        CHECK(Early.Receive(Of(Type), 1) == EEffect::None);
        CHECK(Early.GetCloseCode() == "bad-message");

        FViewerSession Session = Connected(true, true);
        CHECK(Session.Receive(Of(Type), 1) == EEffect::Video);
        CHECK(Session.GetState() == EViewerState::Active);
    }

    // The viewer sends no video message to a desktop that did not launch it with the option.
    FViewerSession Old = Connected(false, true);
    const std::size_t Before = Old.GetQueue().Size();
    CHECK(!Old.SendVideo(Frame, 1) && Old.GetQueue().Size() == Before);
    FViewerSession Early = Connected(true, false);
    CHECK(!Early.SendVideo(Frame, 1));

    FViewerSession Session = Connected(true, true);
    const std::size_t Queued = Session.GetQueue().Size();
    CHECK(Session.SendVideo(Frame, 1) && Session.GetQueue().Size() == Queued + 1);
    // Nothing stays queued for the next connection.
    Session.OnDisconnected(2);
    CHECK(!Session.SendVideo(Frame, 2) && Session.GetQueue().Size() == 0);

    std::printf(Failures ? "%d checks failed\n" : "all checks passed\n", Failures);
    return Failures ? 1 : 0;
}
