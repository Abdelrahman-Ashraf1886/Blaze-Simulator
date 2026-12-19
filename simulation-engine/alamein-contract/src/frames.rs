//! Local V8 geographic axes. All frames use the same origin.
//! ENU = east/north/up. NWU = north/west/up. NED = north/east/down.
//! FLU = forward/left/up. FRD = forward/right/down. FRU = forward/right/up.

/// Estimated horizontal anchor of map_enu in degrees [latitude, longitude].
/// The elevation datum must be supplied separately by the scenario.
pub const V8_ORIGIN_DEG: [f64; 2] = [30.828385, 28.880146];

/// Named tuple types prevent passing ENU components directly to an NWU bridge.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnuM(pub [f64; 3]);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NwuM(pub [f64; 3]);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NedM(pub [f64; 3]);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct UnrealCm(pub [f64; 3]);

impl EnuM {
    pub fn nwu(self) -> NwuM {
        let [e, n, u] = self.0;
        NwuM([n, -e, u])
    }

    pub fn ned(self) -> NedM {
        let [e, n, u] = self.0;
        NedM([n, e, -u])
    }

    pub fn unreal(self) -> UnrealCm {
        let [e, n, u] = self.0;
        UnrealCm([100.0 * e, -100.0 * n, 100.0 * u])
    }
}

impl NwuM {
    pub fn enu(self) -> EnuM {
        let [n, w, u] = self.0;
        EnuM([-w, n, u])
    }

    pub fn ned(self) -> NedM {
        NedM(flu_to_frd(self.0))
    }
}

impl NedM {
    pub fn enu(self) -> EnuM {
        let [n, e, d] = self.0;
        EnuM([e, n, -d])
    }
}

impl UnrealCm {
    pub fn enu(self) -> EnuM {
        let [x, y, z] = self.0;
        EnuM([x / 100.0, -y / 100.0, z / 100.0])
    }
}

pub fn velocity_enu_to_ned_mps([e, n, u]: [f64; 3]) -> [f64; 3] {
    [n, e, -u]
}

pub fn velocity_enu_to_unreal_cmps([e, n, u]: [f64; 3]) -> [f64; 3] {
    [100.0 * e, -100.0 * n, 100.0 * u]
}

/// Body axes. This proper half-turn is its own inverse.
pub fn flu_to_frd([forward, left, up]: [f64; 3]) -> [f64; 3] {
    [forward, -left, -up]
}

/// FLU camera mount to optical (right, down, forward), after camera extrinsics.
pub fn camera_flu_to_optical([forward, left, up]: [f64; 3]) -> [f64; 3] {
    [-left, -up, forward]
}

pub fn optical_to_camera_flu([right, down, forward]: [f64; 3]) -> [f64; 3] {
    [forward, -right, -down]
}

/// Reflection S = diag(1,-1,1). Axial vectors transform with det(S) S.
/// For world ENU or body FLU, retaining SI units (rad/s or N m).
pub fn axial_to_unreal_si([x, y, z]: [f64; 3]) -> [f64; 3] {
    [-x, y, -z]
}

/// Body-to-world rotation, Hamilton convention, scalar last.
/// Inputs are normalized. Non-finite or degenerate rotations are rejected.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rotation([f64; 4]);

impl Rotation {
    pub fn from_xyzw([x, y, z, w]: [f64; 4]) -> Option<Self> {
        let len = x.hypot(y).hypot(z.hypot(w));
        if !len.is_finite() || len <= f64::EPSILON {
            return None;
        }
        Some(Self([x / len, y / len, z / len, w / len]))
    }

    pub fn xyzw(self) -> [f64; 4] {
        self.0
    }

    pub fn wxyz(self) -> [f64; 4] {
        let [x, y, z, w] = self.0;
        [w, x, y, z]
    }

    /// Rotate world axes only. Equivalent to left multiplication by yaw ±90°.
    fn world_quarter_turn(self, sign: f64) -> Self {
        let [x, y, z, w] = self.0;
        let c = std::f64::consts::FRAC_1_SQRT_2;
        Self([
            c * (x - sign * y),
            c * (y + sign * x),
            c * (z + sign * w),
            c * (w - sign * z),
        ])
    }

    /// For matching basis changes on world and body, transform the vector
    /// part as an axial vector and preserve the scalar.
    fn change_both(self, transform: fn([f64; 3]) -> [f64; 3]) -> Self {
        let [x, y, z, w] = self.0;
        let [a, b, c] = transform([x, y, z]);
        Self([a, b, c, w])
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FluToEnu(pub Rotation);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FluToNwu(pub Rotation);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrdToNed(pub Rotation);
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FruToUnreal(pub Rotation);

impl FluToEnu {
    pub fn nwu(self) -> FluToNwu {
        FluToNwu(self.0.world_quarter_turn(-1.0))
    }

    pub fn ned(self) -> FrdToNed {
        self.nwu().ned()
    }

    pub fn unreal(self) -> FruToUnreal {
        FruToUnreal(self.0.change_both(axial_to_unreal_si))
    }
}

impl FluToNwu {
    pub fn enu(self) -> FluToEnu {
        FluToEnu(self.0.world_quarter_turn(1.0))
    }

    pub fn ned(self) -> FrdToNed {
        FrdToNed(self.0.change_both(flu_to_frd))
    }
}

impl FrdToNed {
    pub fn enu(self) -> FluToEnu {
        FluToNwu(self.0.change_both(flu_to_frd)).enu()
    }
}

impl FruToUnreal {
    pub fn enu(self) -> FluToEnu {
        FluToEnu(self.0.change_both(axial_to_unreal_si))
    }
}
