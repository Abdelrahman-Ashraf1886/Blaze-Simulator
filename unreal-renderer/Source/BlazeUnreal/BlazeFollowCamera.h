#pragma once

// The Follow camera: behind and above the drone, turning with its heading. Standard library only, so that
// follow_camera/test_follow_camera.py can test it without Unreal Engine.
// Everything here is in the simulator's axes: metres, X forward, Y left, Z up, angles in radians, counter-clockwise from above.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <utility>
#include <vector>

namespace BlazeFollow
{
constexpr double Pi = 3.14159265358979323846;

struct FVec
{
    double X = 0, Y = 0, Z = 0;
    FVec operator+(const FVec& B) const { return {X + B.X, Y + B.Y, Z + B.Z}; }
    FVec operator-(const FVec& B) const { return {X - B.X, Y - B.Y, Z - B.Z}; }
    FVec operator*(double S) const { return {X * S, Y * S, Z * S}; }
    double SizeSquared() const { return X * X + Y * Y + Z * Z; }
};

struct FQuaternion
{
    double X = 0, Y = 0, Z = 0, W = 1;

    FVec Rotate(const FVec& V) const
    {
        const FVec T = FVec{Y * V.Z - Z * V.Y, Z * V.X - X * V.Z, X * V.Y - Y * V.X} * 2.0;
        return V + T * W + FVec{Y * T.Z - Z * T.Y, Z * T.X - X * T.Z, X * T.Y - Y * T.X};
    }
    FVec Unrotate(const FVec& V) const { return FQuaternion{-X, -Y, -Z, W}.Rotate(V); }
};

inline double WrapAngle(double Angle) { return std::remainder(Angle, 2 * Pi); }

// One collision shape of the flight model. A cylinder stands along its own Z and has Half = (radius, radius, height / 2).
struct FShape
{
    FVec Center;
    FQuaternion Rotation;
    FVec Half;
    bool bCylinder = false;

    double Reach() const { return std::sqrt(Half.SizeSquared()); }

    bool Contains(const FVec& Local, double Margin) const
    {
        if (std::abs(Local.Z) >= Half.Z + Margin) return false;
        if (bCylinder) return std::hypot(Local.X, Local.Y) < Half.X + Margin;
        return std::abs(Local.X) < Half.X + Margin && std::abs(Local.Y) < Half.Y + Margin;
    }

    // How far a point can go from Start along the unit vector Direction before it enters the shape grown by Margin.
    double Enter(const FVec& Start, const FVec& Direction, double Margin) const
    {
        constexpr double Never = std::numeric_limits<double>::infinity();
        double Near = 0, Far = Never;
        const auto Slab = [&](double S, double D, double H)
        {
            if (std::abs(D) < 1e-12) return std::abs(S) < H;
            const double A = (-H - S) / D, B = (H - S) / D;
            Near = std::max(Near, std::min(A, B));
            Far = std::min(Far, std::max(A, B));
            return Near < Far;
        };
        if (!Slab(Start.Z, Direction.Z, Half.Z + Margin)) return Never;
        if (!bCylinder)
            return Slab(Start.X, Direction.X, Half.X + Margin) && Slab(Start.Y, Direction.Y, Half.Y + Margin) ? Near : Never;
        const double Radius = Half.X + Margin;
        const double A = Direction.X * Direction.X + Direction.Y * Direction.Y;
        const double B = Start.X * Direction.X + Start.Y * Direction.Y;
        const double C = Start.X * Start.X + Start.Y * Start.Y - Radius * Radius;
        if (A < 1e-12) return C < 0 ? Near : Never;
        const double Root = B * B - A * C;
        if (Root <= 0) return Never;
        Near = std::max(Near, (-B - std::sqrt(Root)) / A);
        Far = std::min(Far, (-B + std::sqrt(Root)) / A);
        return Near < Far ? Near : Never;
    }
};

struct FGround
{
    // A flat floor at zero, unless there are heights. Samples lie Cell metres apart, the northern row first.
    bool bFlat = false;
    int Rows = 0, Columns = 0;
    double West = 0, North = 0, Cell = 1;
    std::vector<double> Heights;

    double At(double X, double Y) const
    {
        constexpr double None = -std::numeric_limits<double>::infinity();
        if (Heights.empty()) return bFlat ? 0 : None;
        const double Column = std::clamp((X - West) / Cell, 0.0, Columns - 1.0);
        const double Row = std::clamp((North - Y) / Cell, 0.0, Rows - 1.0);
        const int C = std::min(static_cast<int>(Column), Columns - 2), R = std::min(static_cast<int>(Row), Rows - 2);
        const double U = Column - C, V = Row - R;
        const auto Height = [&](int Down, int Right) { return Heights[static_cast<std::size_t>(R + Down) * Columns + C + Right]; };
        // Every cell is split from south-west to north-east, as in Rapier.
        const double NE = Height(0, 1), SW = Height(1, 0);
        return U + V <= 1 ? Height(0, 0) + U * (NE - Height(0, 0)) + V * (SW - Height(0, 0))
            : Height(1, 1) + (1 - U) * (SW - Height(1, 1)) + (1 - V) * (NE - Height(1, 1));
    }
};

struct FFraming
{
    double Distance = 2.67; // Behind the drone.
    double Height = 0.95;   // Above the drone.
    double LookUp = 0;      // The camera looks at a point this far above the drone.
};

struct FView
{
    FVec Position;
    double Yaw = 0;
    double Pitch = 0; // Positive looks up. There is never any roll.
};

class FFollowCamera
{
public:
    static constexpr double HeadingLagS = 0.25;
    static constexpr double ReturnLagS = 0.35; // Going back out after an obstacle. Moving in is immediate.
    static constexpr double Clearance = 0.2;
    static constexpr double TeleportM = 5;

    FFraming Framing;
    FGround Ground;
    std::vector<FShape> Shapes;

    // The next update starts behind the drone, without a swing.
    void Snap() { bSnap = true; }
    double Heading() const { return Yaw; }

    FView Update(const FVec& Drone, const FQuaternion& Rotation, double DeltaS)
    {
        const bool bFirst = bSnap || (Drone - Last).SizeSquared() > TeleportM * TeleportM;
        bSnap = false;
        Last = Drone;
        const auto Blend = [&](double LagS) { return bFirst ? 1.0 : 1 - std::exp(-std::max(DeltaS, 0.0) / LagS); };

        // Where the nose points, seen from above. That has no meaning on the back or with the nose straight up or
        // down, so the last heading stays until the drone is upright again.
        const FVec Nose = Rotation.Rotate({1, 0, 0});
        const bool bUpright = Rotation.Rotate({0, 0, 1}).Z > 0 && std::hypot(Nose.X, Nose.Y) > 0.1;
        if (bUpright) Target = std::atan2(Nose.Y, Nose.X);
        Yaw = WrapAngle(Yaw + WrapAngle(Target - Yaw) * Blend(HeadingLagS));

        // First straight up, then straight back. With a wall behind the drone the camera ends above it, not inside it.
        FindNearby(Drone);
        const FVec Up{0, 0, 1}, Back{-std::cos(Yaw), -std::sin(Yaw), 0};
        const auto Extend = [&](double& Length, double Free) { Length = std::min(Free, Length + (Free - Length) * Blend(ReturnLagS)); };
        Extend(Rise, FreeWay(Drone, Up, Framing.Height));
        const FVec Top = Drone + Up * Rise;
        Extend(Reach, FreeWay(Top, Back, Framing.Distance));

        FView View;
        View.Position = Top + Back * Reach;
        // On a slope the camera goes up with the ground, as far as nothing is in the way.
        const double Floor = Ground.At(View.Position.X, View.Position.Y) + Clearance;
        if (View.Position.Z < Floor)
            View.Position.Z += FreeWay(View.Position, Up, Floor - View.Position.Z);
        View.Yaw = Yaw;
        const double Aim = Drone.Z + Framing.LookUp * Reach / Framing.Distance;
        View.Pitch = std::max(std::atan2(Aim - View.Position.Z, std::max(Reach, 0.01)), -85 * Pi / 180);
        return View;
    }

private:
    void FindNearby(const FVec& Drone)
    {
        Nearby.clear();
        const double Range = Framing.Distance + 2 * Framing.Height + Clearance;
        for (const FShape& Shape : Shapes)
        {
            const double Limit = Range + Shape.Reach();
            // A drone inside a shape says nothing about where the camera may go, so that shape is left out.
            if ((Shape.Center - Drone).SizeSquared() < Limit * Limit && !Shape.Contains(Shape.Rotation.Unrotate(Drone - Shape.Center), 0))
                Nearby.push_back(&Shape);
        }
    }

    double FreeWay(const FVec& Start, const FVec& Direction, double Length) const
    {
        for (const FShape* Shape : Nearby)
        {
            const FVec From = Shape->Rotation.Unrotate(Start - Shape->Center), Way = Shape->Rotation.Unrotate(Direction);
            // Already closer than the clearance: moving away or along must stay possible, moving in must not.
            const double Free = Shape->Contains(From, Clearance)
                ? Shape->Enter(From, Way, 0) - Clearance : Shape->Enter(From, Way, Clearance);
            Length = std::min(Length, std::max(Free, 0.0));
        }
        return Length;
    }

    std::vector<const FShape*> Nearby;
    FVec Last;
    double Target = 0;
    double Yaw = 0;
    double Rise = 0;
    double Reach = 0;
    bool bSnap = true;
};
}
