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
    if (Path.size() < 2 || Path.size() > 256 || Path.front().TimeMs != 0) return false;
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
}
