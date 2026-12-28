#pragma once

#include "BlazeControlCore.h"

// Alamein's local movers are sampled from the flight's own clock, including
// after a pause, reset or TCP snapshot. No integration on the render thread.
namespace BlazeCampus
{
struct FPoint
{
    double TimeMs = 0;
    std::array<double, 3> PositionM{};
    double YawRad = 0;
};

using FPath = std::vector<FPoint>;

inline bool ValidLoop(const FPath& Path)
{
    if (Path.size() < 2 || Path.size() > 1024 || Path.front().TimeMs != 0) return false;
    double Previous = -1;
    for (const auto& Point : Path)
    {
        if (!BlazeControl::IsFiniteBits(Point.TimeMs) || Point.TimeMs <= Previous || Point.TimeMs > 86400000
            || !BlazeControl::IsFiniteBits(Point.YawRad) || std::fabs(Point.YawRad) > 100) return false;
        for (const double Axis : Point.PositionM)
            if (!BlazeControl::IsFiniteBits(Axis) || std::fabs(Axis) > 2000) return false;
        Previous = Point.TimeMs;
    }
    return Path.back().PositionM == Path.front().PositionM && Path.back().YawRad == Path.front().YawRad;
}

inline double ShortTurn(double From, double To)
{
    constexpr double Pi = 3.141592653589793;
    const double D = std::fmod(std::fmod(To, 2 * Pi) - std::fmod(From, 2 * Pi), 2 * Pi);
    return D > Pi ? D - 2 * Pi : D < -Pi ? D + 2 * Pi : D;
}

// A loop validated by ValidLoop, at a nonnegative finite simulation time.
// Cylindrical walkers have no physical heading. Face along the current segment.
inline FPoint Sample(const FPath& Path, double TimeS, bool bWalker)
{
    const double Ms = std::fmod(TimeS, Path.back().TimeMs / 1000.0) * 1000.0;
    std::size_t I = 1;
    while (I + 1 < Path.size() && Path[I].TimeMs <= Ms) ++I;
    const FPoint& A = Path[I - 1];
    const FPoint& B = Path[I];
    const double Alpha = (Ms - A.TimeMs) / (B.TimeMs - A.TimeMs);
    FPoint Out;
    Out.TimeMs = Ms;
    for (std::size_t Axis = 0; Axis < 3; ++Axis)
        Out.PositionM[Axis] = A.PositionM[Axis] + Alpha * (B.PositionM[Axis] - A.PositionM[Axis]);
    Out.YawRad = bWalker ? std::atan2(B.PositionM[1] - A.PositionM[1], B.PositionM[0] - A.PositionM[0])
        : A.YawRad + ShortTurn(A.YawRad, B.YawRad) * Alpha;
    return Out;
}

struct FMotion
{
    std::array<double, 3> PositionM{};
    double YawRad = 0;       // As given by the path.
    double TravelYawRad = 0; // Along the movement. A pause keeps the last direction.
    double SpeedMps = 0;
    double TravelM = 0;      // Covered since the start of the loop.
    double SteerRad = 0;     // Front wheels, from the turn of the current segment.
};

inline double Leg(const FPoint& A, const FPoint& B)
{
    return std::hypot(B.PositionM[0] - A.PositionM[0], B.PositionM[1] - A.PositionM[1]);
}

// A loop validated by ValidLoop, at a nonnegative finite simulation time.
inline FMotion Motion(const FPath& Path, double TimeS, double WheelBaseM)
{
    const FPoint At = Sample(Path, TimeS, false);
    const std::size_t Legs = Path.size() - 1;
    std::size_t I = 0;
    while (I + 1 < Legs && Path[I + 1].TimeMs <= At.TimeMs) ++I;
    FMotion Out;
    Out.PositionM = At.PositionM;
    Out.YawRad = At.YawRad;
    for (std::size_t K = 0; K < I; ++K) Out.TravelM += Leg(Path[K], Path[K + 1]);
    const double Length = Leg(Path[I], Path[I + 1]);
    const double Ms = Path[I + 1].TimeMs - Path[I].TimeMs;
    Out.TravelM += Length * (At.TimeMs - Path[I].TimeMs) / Ms;
    Out.SpeedMps = Length / Ms * 1000.0;
    for (std::size_t Back = 0; Back < Legs; ++Back)
    {
        const std::size_t K = (I + Legs - Back) % Legs;
        const double Moved = Leg(Path[K], Path[K + 1]);
        if (Moved < 0.001) continue;
        Out.TravelYawRad = std::atan2(Path[K + 1].PositionM[1] - Path[K].PositionM[1], Path[K + 1].PositionM[0] - Path[K].PositionM[0]);
        Out.SteerRad = std::atan(WheelBaseM * ShortTurn(Path[K].YawRad, Path[K + 1].YawRad) / std::fmax(Moved, 0.2));
        Out.SteerRad = std::fmax(-0.66, std::fmin(0.66, Out.SteerRad));
        break;
    }
    return Out;
}

struct FGait
{
    double YawRad = 0;    // Along the movement, turning over a short time.
    double Walk = 0;      // 1 walking, 0 standing.
    double DistanceM = 0; // Walked since time 0, over all loops.
};

inline double Ease(double T)
{
    T = std::fmax(0.0, std::fmin(1.0, T));
    return T * T * (3 - 2 * T);
}

// How somebody walks a loop validated by ValidLoop. It depends on the simulation time alone, so a pause, a reset and slow motion need no care.
// Somebody who stands between two walks fades and turns while standing: the feet then stay in place from the first step to the last.
inline FGait Gait(const FPath& Path, double TimeS)
{
    constexpr double TurnMs = 400, FadeMs = 250;
    const std::size_t Legs = Path.size() - 1;
    const double LoopMs = Path.back().TimeMs, Ms = std::fmod(TimeS, LoopMs / 1000.0) * 1000.0;
    const auto Length = [&](std::size_t K) { return Leg(Path[K], Path[K + 1]); };
    const auto Lasts = [&](std::size_t K) { return Path[K + 1].TimeMs - Path[K].TimeMs; };
    const auto Moves = [&](std::size_t K) { return Length(K) >= 0.001; };
    const auto Heads = [&](std::size_t K)
    {
        return std::atan2(Path[K + 1].PositionM[1] - Path[K].PositionM[1], Path[K + 1].PositionM[0] - Path[K].PositionM[0]);
    };
    std::size_t I = 0;
    while (I + 1 < Legs && Path[I + 1].TimeMs <= Ms) ++I;
    const double Since = Ms - Path[I].TimeMs, Left = Path[I + 1].TimeMs - Ms;

    FGait Out;
    double LoopM = 0;
    for (std::size_t K = 0; K < Legs; ++K)
    {
        if (K < I) Out.DistanceM += Length(K);
        LoopM += Length(K);
    }
    if (LoopM < 0.001) return Out;
    Out.DistanceM += Length(I) * Since / Lasts(I) + LoopM * std::floor(TimeS * 1000.0 / LoopMs);

    // The walks before and after this moment, with the time that is stood still next to them.
    const auto Look = [&](bool bBack, double& StillMs)
    {
        std::size_t K = I;
        for (std::size_t N = 0; N < Legs; ++N)
        {
            K = bBack ? (K + Legs - 1) % Legs : (K + 1) % Legs;
            if (Moves(K)) break;
            StillMs += Lasts(K);
        }
        return K;
    };
    double Before = 0, After = 0;
    const std::size_t Last = Look(true, Before), Next = Look(false, After);
    // Part of the turn from walk A to walk B done, AtMs after the end of A. A long stand turns at its end, a short one or none around its middle.
    const auto Turned = [&](std::size_t A, std::size_t B, double StillMs, double AtMs)
    {
        const double Spill = std::fmax(0.0, (TurnMs - StillMs) / 2);
        const double From = StillMs >= TurnMs ? StillMs - TurnMs : -std::fmin(Spill, Lasts(A) / 2);
        const double To = StillMs + std::fmin(Spill, Lasts(B) / 2);
        return Ease((AtMs - From) / (To - From));
    };
    const auto Between = [&](std::size_t A, std::size_t B, double Done) { return Heads(A) + ShortTurn(Heads(A), Heads(B)) * Done; };
    if (!Moves(I))
    {
        const double StillMs = Before + Lasts(I) + After, AtMs = Before + Since, Fade = std::fmin(FadeMs, StillMs / 2);
        Out.Walk = Ease(1 - std::fmin(AtMs, StillMs - AtMs) / Fade);
        Out.YawRad = Between(Last, Next, Turned(Last, Next, StillMs, AtMs));
        return Out;
    }
    Out.Walk = 1;
    const double Arrived = Turned(Last, I, Before, Before + Since);
    Out.YawRad = Arrived < 1 ? Between(Last, I, Arrived) : Between(I, Next, Turned(I, Next, After, -Left));
    return Out;
}
}
