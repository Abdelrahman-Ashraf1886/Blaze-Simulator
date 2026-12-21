#pragma once

#include "CoreMinimal.h"
#include "BlazeControlCore.h"

class FJsonObject;
class FSocket;

// Reliable control channel to the desktop. See unreal-renderer/PROTOCOL.md.
// Polled from the Game Thread only. It never blocks and starts no thread.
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

    // OnSession receives the new session ID. OnSnapshot receives a pose to show now.
    void Poll(double NowS, TFunctionRef<void(const FString&)> OnSession,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot);

    // Whether a UDP pose may be shown. Remembers the step if so.
    bool AcceptPose(const FString& SessionId, int64 Step);

private:
    enum class EIo { Ok, Lost };

    void Open(double NowS);
    void Disconnect(double NowS);
    bool IsWritable() const;
    EIo Receive(double NowS, TFunctionRef<void(const FString&)> OnSession,
        TFunctionRef<void(const BlazeControl::FInbound&)> OnSnapshot);
    EIo Send();
    std::string Encode(const BlazeControl::FOutbound& Message) const;

    BlazeControl::FViewerSession Session;
    BlazeControl::FLineFramer Framer;
    FSocket* Socket = nullptr;
    std::string Outgoing;
    size_t OutgoingSent = 0;
    uint16 Port = 0;
    bool bConnected = false;
    bool bWriteClosed = false;
    bool bLoggedWaiting = false;
};
