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
}
