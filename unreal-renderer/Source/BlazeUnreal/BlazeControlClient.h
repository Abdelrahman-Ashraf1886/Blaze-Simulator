#pragma once

#include "CoreMinimal.h"
#include "BlazeControlCore.h"

class FJsonObject;
class FSocket;

// Reliable control channel to the desktop. See unreal-renderer/PROTOCOL.md.
// Polled from the Game Thread, and starts no thread. Only SendVideo and TakeReleases may be called from another thread.
class FBlazeControlClient
{
public:
    // True when the command line asks for control at all, even with an unusable address or token.
    static bool IsRequested(const TCHAR* CommandLine);

    // Logs the problem and returns false when the address or token is unusable.
    static bool ParseCommandLine(const TCHAR* CommandLine, uint16& OutPort, std::string& OutToken);

    // Fills ObstacleCount and CollidersDigest from flightStart.environment.obstacles.
    static void DescribeColliders(const FJsonObject& Model, BlazeControl::FViewerConfig& Config);

    FBlazeControlClient(uint16 InPort, BlazeControl::FViewerConfig Config);
    ~FBlazeControlClient();
    FBlazeControlClient(const FBlazeControlClient&) = delete;
    FBlazeControlClient& operator=(const FBlazeControlClient&) = delete;

    // OnSession receives the new session ID. OnSnapshot receives a pose to show now. OnVideo receives a shared video
    // request, after everything else and outside the lock, so it may stop a stream whose thread is sending.
    void Poll(double NowS, TFunctionRef<void(const FString&)> OnSession,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnVideo);

    // Whether a UDP pose may be shown. Remembers the step if so.
    bool AcceptPose(const FString& SessionId, int64 Step);

    // Sends a shared video message at once. Any thread. False when no accepted desktop is connected.
    bool SendVideo(const BlazeControl::FOutbound& Message);

    // Reads the socket now and takes out the videoRelease messages. Everything else waits for Poll. Any thread.
    // Without this a texture would come back only once per drawn frame.
    TArray<BlazeControl::FInbound> TakeReleases();

    // Counts connections whose world was accepted, or 0 while there is none.
    int32 ActiveConnection() const;

    // The process at the other end of the authenticated connection, as Windows reports it. 0 when unknown.
    uint32 PeerProcessId() const;

private:
    enum class EIo { Ok, Lost };

    void PollLocked(double NowS, TFunctionRef<void(const FString&)> OnSession,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot, TArray<BlazeControl::FInbound>& Video);
    void Open(double NowS);
    void Disconnect(double NowS);
    bool IsWritable() const;
    EIo Receive(double NowS, TFunctionRef<void(const FString&)> OnSession,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot, TArray<BlazeControl::FInbound>& Video);
    void ReadLines();
    EIo Send();
    std::string Encode(const BlazeControl::FOutbound& Message) const;

    mutable FCriticalSection Lock;
    int32 Connections = 0;
    BlazeControl::FViewerSession Session;
    BlazeControl::FLineFramer Framer;
    // Received and not handled yet.
    std::vector<std::string> Lines;
    bool bReadLost = false;
    bool bOversize = false;
    FSocket* Socket = nullptr;
    std::string Outgoing;
    size_t OutgoingSent = 0;
    uint16 Port = 0;
    bool bConnected = false;
    bool bWriteClosed = false;
    bool bLoggedWaiting = false;
};
