// Tests BlazeFollowCamera.h without Unreal. Run it with test_follow_camera.py, which can also add the collision shapes of real flight models.
#include "BlazeFollowCamera.h"

#include <cstdio>
#include <fstream>
#include <random>
#include <string>

using namespace BlazeFollow;

namespace
{
int Failures = 0;
void Check(bool bOk, const char* What)
{
    if (bOk) return;
    ++Failures;
    std::printf("FAILED: %s\n", What);
}
constexpr double Degree = Pi / 180;
FQuaternion Multiply(const FQuaternion& A, const FQuaternion& B)
{
    return {A.W * B.X + A.X * B.W + A.Y * B.Z - A.Z * B.Y, A.W * B.Y - A.X * B.Z + A.Y * B.W + A.Z * B.X,
        A.W * B.Z + A.X * B.Y - A.Y * B.X + A.Z * B.W, A.W * B.W - A.X * B.X - A.Y * B.Y - A.Z * B.Z};
}
FQuaternion Turn(double Yaw, double Pitch = 0, double Roll = 0)
{
    const auto Half = [](double Angle) { return std::pair(std::sin(Angle * Degree / 2), std::cos(Angle * Degree / 2)); };
    const auto [Sz, Cz] = Half(Yaw);
    const auto [Sy, Cy] = Half(Pitch);
    const auto [Sx, Cx] = Half(Roll);
    return Multiply(Multiply({0, 0, Sz, Cz}, {0, Sy, 0, Cy}), {Sx, 0, 0, Cx});
}
bool Near(double A, double B, double Tolerance = 1e-9) { return std::abs(A - B) <= Tolerance; }

void Behind()
{
    FFollowCamera Camera;
    const FVec Drone{10, 20, 5};
    FView View = Camera.Update(Drone, Turn(0), 0);
    Check(Near(View.Position.X, 10 - 2.67) && Near(View.Position.Y, 20) && Near(View.Position.Z, 5.95), "starts behind and above");
    Check(View.Pitch < 0 && Near(View.Yaw, 0), "looks forward and down at the drone");
    Camera.Snap();
    View = Camera.Update(Drone, Turn(90), 0.01);
    Check(Near(View.Position.X, 10) && Near(View.Position.Y, 20 - 2.67), "a snap goes behind at once, nose to the left (+Y)");
    // Yawing left swings the camera to the drone's right, and it settles behind.
    for (int Frame = 0; Frame < 300; ++Frame) View = Camera.Update(Drone, Turn(180), 1.0 / 60);
    Check(Near(View.Position.X, 10 + 2.67, 1e-3) && Near(View.Position.Y, 20, 1e-2), "settles behind after a turn");
}

void Smoothing()
{
    double After[3];
    const double Rates[3] = {30, 60, 144};
    for (int Index = 0; Index < 3; ++Index)
    {
        FFollowCamera Camera;
        Camera.Update({}, Turn(0), 0);
        for (int Frame = 0; Frame < static_cast<int>(Rates[Index] / 2); ++Frame) Camera.Update({}, Turn(90), 1 / Rates[Index]);
        After[Index] = Camera.Heading() / Degree;
    }
    Check(Near(After[0], After[1], 1e-6) && Near(After[1], After[2], 1e-6), "the same after half a second at 30, 60 and 144 frames per second");
    Check(After[0] > 70 && After[0] < 85, "about a quarter of a second of lag");
    // A steady turn: the camera trails by the lag.
    FFollowCamera Camera;
    Camera.Update({}, Turn(0), 0);
    double Yaw = 0;
    for (int Frame = 0; Frame < 600; ++Frame) Camera.Update({}, Turn(Yaw += 90.0 / 60), 1.0 / 60);
    const double Lag = WrapAngle(Yaw * Degree - Camera.Heading()) / Degree / 90;
    Check(Lag > 0.2 && Lag < 0.3, "0.2 to 0.3 s behind in a steady turn");
}

void ShortWay()
{
    for (const double Side : {1.0, -1.0})
    {
        FFollowCamera Camera;
        Camera.Update({}, Turn(170 * Side), 0);
        for (int Frame = 0; Frame < 200; ++Frame)
        {
            Camera.Update({}, Turn(-170 * Side), 1.0 / 60);
            Check(std::abs(Camera.Heading()) > 169 * Degree, "crosses 180 degrees the short way");
        }
        Check(Near(Camera.Heading(), -170 * Side * Degree, 1e-3), "arrives on the other side of 180 degrees");
    }
}

void Tilt()
{
    FFollowCamera Camera;
    const FView Level = Camera.Update({}, Turn(40), 0);
    for (double Pitch = -80; Pitch <= 80; Pitch += 10)
        for (double Roll = -80; Roll <= 80; Roll += 10)
        {
            const FView View = Camera.Update({}, Turn(40, Pitch, Roll), 0.1);
            Check((View.Position - Level.Position).SizeSquared() < 1e-12 && Near(View.Pitch, Level.Pitch), "roll and pitch do nothing");
        }
    for (double Pitch = 0; Pitch <= 360; Pitch += 2) Camera.Update({}, Turn(40, Pitch), 1.0 / 60);
    Check(Near(Camera.Heading(), 40 * Degree, 1e-6), "a flip forward does not turn the camera");
    for (double Roll = 0; Roll <= 360; Roll += 2) Camera.Update({}, Turn(40, 0, Roll), 1.0 / 60);
    Check(Near(Camera.Heading(), 40 * Degree, 1e-6), "a roll does not turn the camera");
}

void LockedPosition()
{
    FFollowCamera Camera;
    FVec Drone{};
    const FVec Offset = Camera.Update(Drone, Turn(25), 0).Position - Drone;
    std::mt19937 Random(7);
    std::uniform_real_distribution<double> Step(-0.6, 0.6);
    for (int Frame = 0; Frame < 1000; ++Frame)
    {
        Drone = Drone + FVec{Step(Random), Step(Random), Step(Random)};
        Check((Camera.Update(Drone, Turn(25), 1.0 / 60).Position - Drone - Offset).SizeSquared() < 1e-18, "no lag and no jitter in position");
    }
    Camera.Update(Drone, Turn(25), 1.0 / 60);
    Camera.Update(Drone + FVec{50, 0, 0}, Turn(-130), 1.0 / 60);
    Check(Near(Camera.Heading(), -130 * Degree, 1e-9), "a teleport snaps the heading");
}

double Outside(const FShape& Shape, const FVec& Point)
{
    const FVec L = Shape.Rotation.Unrotate(Point - Shape.Center);
    const double Z = std::abs(L.Z) - Shape.Half.Z;
    const double X = Shape.bCylinder ? std::hypot(L.X, L.Y) - Shape.Half.X : std::abs(L.X) - Shape.Half.X;
    const double Y = Shape.bCylinder ? X : std::abs(L.Y) - Shape.Half.Y;
    return std::max({X, Y, Z});
}

void Walls()
{
    FFollowCamera Camera;
    Camera.Ground.bFlat = true;
    Camera.Shapes.push_back({{-3, 0, 5}, Turn(0), {1, 10, 5}, false}); // Its face is at x = -2.
    FView View = Camera.Update({0, 0, 3}, Turn(0), 0);
    Check(Near(View.Position.X, -1.8), "stops 20 cm before a wall");
    View = Camera.Update({-1.5, 0, 3}, Turn(0), 0.01);
    Check(Near(View.Position.X, -1.8) && Near(View.Position.Z, 3.95) && View.Pitch < -60 * Degree, "above the drone when the wall is close");
    View = Camera.Update({-1.5, 0, 3}, Turn(180), 10);
    Check(Near(View.Position.X, 1.17, 1e-6), "back to full distance when the way is free");
    // Coming free again is smooth.
    Camera.Snap();
    double Before = Camera.Update({-1.5, 0, 3}, Turn(0), 0).Position.X - -1.5;
    for (double X = -1.5; X < 3; X += 0.1)
    {
        const double Now = Camera.Update({X, 0, 3}, Turn(0), 1.0 / 60).Position.X - X;
        Check(std::abs(Now - Before) < 0.15, "no jump on the way out");
        Before = Now;
    }
    FFollowCamera Roof;
    Roof.Shapes.push_back({{0, 0, 4}, Turn(0), {10, 10, 0.5}, false}); // Its underside is at z = 3.5.
    Check(Near(Roof.Update({0, 0, 3}, Turn(0), 0).Position.Z, 3.3), "stays under a roof");
    FFollowCamera Floor;
    Floor.Ground.bFlat = true;
    Floor.Framing.Height = 0.05;
    Check(Near(Floor.Update({0, 0, 0}, Turn(0), 0).Position.Z, 0.2), "stays above the ground");
    FFollowCamera Pole;
    Pole.Shapes.push_back({{-1.5, 0, 5}, Turn(0), {0.3, 0.3, 5}, true});
    Check(Near(Pole.Update({0, 0, 3}, Turn(0), 0).Position.X, -1), "stops before a pole");
}

// Lines: B or C, centre, quaternion, half sizes; G for flat ground; T rows columns west north cell, then heights; F distance height look-up.
void Model(const char* Path)
{
    std::ifstream In(Path);
    FFollowCamera Camera;
    std::string Kind;
    while (In >> Kind)
    {
        if (Kind == "G") Camera.Ground.bFlat = true;
        else if (Kind == "F") In >> Camera.Framing.Distance >> Camera.Framing.Height >> Camera.Framing.LookUp;
        else if (Kind == "T")
        {
            In >> Camera.Ground.Rows >> Camera.Ground.Columns >> Camera.Ground.West >> Camera.Ground.North >> Camera.Ground.Cell;
            Camera.Ground.Heights.resize(static_cast<std::size_t>(Camera.Ground.Rows) * Camera.Ground.Columns);
            for (double& Height : Camera.Ground.Heights) In >> Height;
        }
        else
        {
            FShape S;
            In >> S.Center.X >> S.Center.Y >> S.Center.Z >> S.Rotation.X >> S.Rotation.Y >> S.Rotation.Z >> S.Rotation.W >> S.Half.X >> S.Half.Y >> S.Half.Z;
            S.bCylinder = Kind == "C";
            Camera.Shapes.push_back(S);
        }
    }
    Check(!Camera.Shapes.empty(), "the model has shapes");
    // Fly everywhere close to shapes, turning and tilting, and look where the camera went.
    std::mt19937 Random(11);
    std::uniform_real_distribution<double> Unit(-1, 1);
    int Tried = 0, Inside = 0, Under = 0, Close = 0;
    double Deepest = 0;
    for (int Path_ = 0; Path_ < 3000; ++Path_)
    {
        const FShape& Beside = Camera.Shapes[Random() % Camera.Shapes.size()];
        const FVec Out{Unit(Random), Unit(Random), Unit(Random) * 0.5};
        FVec Drone = Beside.Center + Beside.Rotation.Rotate({Out.X * (Beside.Half.X + 2), Out.Y * (Beside.Half.Y + 2), Out.Z * (Beside.Half.Z + 1)});
        const FVec Speed{Unit(Random) * 8, Unit(Random) * 8, Unit(Random) * 2};
        double Yaw = Unit(Random) * 180;
        const double Rate = Unit(Random) * 200;
        Camera.Snap();
        for (int Frame = 0; Frame < 60; ++Frame, Drone = Drone + Speed * (1.0 / 60), Yaw += Rate / 60)
        {
            bool bFree = Drone.Z > Camera.Ground.At(Drone.X, Drone.Y);
            for (const FShape& S : Camera.Shapes) if (bFree && (S.Center - Drone).SizeSquared() < 9 + 2 * S.Reach() * S.Reach() && Outside(S, Drone) < 0.3) bFree = false;
            if (!bFree) break; // The drone would have hit something.
            const FVec Eye = Camera.Update(Drone, Turn(Yaw, Unit(Random) * 40, Unit(Random) * 40), 1.0 / 60).Position;
            ++Tried;
            double Least = 1e9;
            for (const FShape& S : Camera.Shapes)
                if (std::pow(S.Reach() + 1, 2) > (S.Center - Eye).SizeSquared()) Least = std::min(Least, Outside(S, Eye));
            if (Least < 0) { ++Inside; Deepest = std::min(Deepest, Least); }
            if (Least < 0.19) ++Close;
            if (Eye.Z < Camera.Ground.At(Eye.X, Eye.Y)) ++Under;
        }
    }
    std::printf("%s: %d shapes, %d frames, camera inside a shape %d times (deepest %.3f m), under the ground %d, nearer than 19 cm %d\n",
        Path, static_cast<int>(Camera.Shapes.size()), Tried, Inside, -Deepest, Under, Close);
    Check(Tried > 10000 && Inside == 0 && Under == 0, "never inside a shape or under the ground");
}
}

int main(int Count, char** Values)
{
    Behind();
    Smoothing();
    ShortWay();
    Tilt();
    LockedPosition();
    Walls();
    for (int Index = 1; Index < Count; ++Index) Model(Values[Index]);
    std::puts(Failures ? "tests failed" : "all checks passed");
    return Failures != 0;
}
