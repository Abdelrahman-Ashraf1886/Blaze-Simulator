"""Dated manufacturer references for the camera drawings.

Envelope overrides are in drawing axes: horizontal span, front-to-back depth,
vertical height. None means use the complete envelope in the seed.
"""
from dataclasses import dataclass

ZED = "https://support.stereolabs.com/articles/9573039616-where-can-i-find-a-comparison-table-for-the-zed-stereo-cameras"
FAKRA = "https://support.stereolabs.com/articles/6548481498-what-type-of-gmsl2-cable-should-i-use-with-my-zed-x-camera"
LUX = "https://docs.luxonis.com/hardware/products/"
LUX_SHOP = "https://checkout.luxonis.com/products/"
RS = "https://www.realsenseai.com/wp-content/uploads/2026/03/RealSense-D400-Series-Datasheet-Mar-2026.pdf"
D457 = "https://www.realsenseai.com/wp-content/uploads/2026/04/RealSense_D401_D415_D430_D457_Compare_Table.pdf#page=1"
D457_PORTS = "https://realsenseai.com/wp-content/uploads/2025/12/RealSense-D457-Datasheet-Dec-2025.pdf#page=21"
D555 = "https://www.realsenseai.com/wp-content/uploads/2025/08/D555-Datasheet-v1.1.pdf#page=3"
PI = "https://www.raspberrypi.com/products/camera-module-3/"
PI_BRIEF = "https://pip-assets.raspberrypi.com/categories/786-raspberry-pi-camera-module-3/documents/RP-008151-DS-1-camera-module-3-product-brief.pdf#page=4"
RUNCAM = "https://runcam.com/products/"
PHOENIX_MANUAL = "https://www.runcam.com/download/Phoenix2/Phoenix_2_Manual.pdf#page=1"
SIYI = "https://www.siyi.biz/en/product/"
GIMBAL = SIYI + "tri-axis-single-camera-gimbal/"
ZT6 = SIYI + "tri-axis-multi-sensor-gimbal-pod/zt6/"
A2 = SIYI + "single-axis-agri-camera/a2-mini/spec/"


@dataclass(frozen=True)
class Camera:
    envelope: tuple | None
    source: str
    lenses: int
    sockets: tuple
    style: str
    baseline: float | None = None
    connector_source: str | None = None
    notes: str = ""


CAMERAS = {
    "ZED 2i, wide lens (2.1 mm)": Camera((175.3, 30.3, 43.1), ZED, 2, ("USB-C",), "zed"),
    "ZED Mini": Camera((124.5, 30.5, 26.5), ZED, 2, ("USB-C",), "zed"),
    "ZED X, wide lens": Camera(None, ZED, 2, ("FAKRA Z",), "zed", connector_source=FAKRA),
    "ZED X Mini, wide lens": Camera(None, ZED, 2, ("FAKRA Z",), "zed", connector_source=FAKRA),
    "ZED X Nano": Camera(None, ZED, 2, ("FAKRA Z",), "zed", connector_source=FAKRA),
    "OAK-D Lite": Camera(None, LUX + "oak-d-lite", 3, ("USB-C",), "oak",
                         connector_source=LUX_SHOP + "oak-d-lite-1"),
    "OAK-D Pro": Camera((97, 29.5, 23.1), LUX_SHOP + "oak-d-pro", 3, ("USB-C",), "oak-active"),
    "OAK-D S2": Camera((98, 30, 25), "https://files.luxonis.com/store-files/Series2-ip66-cert.pdf#page=2",
                       3, ("USB-C",), "oak", 75, LUX + "oak-d-s2",
                       "Uses the dimensions of the OAK-D S2 test unit in Luxonis's published report."),
    "OAK-D W": Camera((97, 29.5, 23.1), LUX_SHOP + "oak-d-w", 3, ("USB-C",), "oak", 75),
    "OAK-D Short Range": Camera((56, 25.4, 36), LUX_SHOP + "oak-d-sr", 3, ("USB-C",), "oak", 20),
    "OAK-1 Lite": Camera((36, 27.8, 54.5), LUX_SHOP + "oak-1-lite", 1, ("USB-C",), "oak"),
    "OAK-D Pro PoE": Camera((111, 31.3, 40), LUX_SHOP + "oak-d-pro-poe", 3,
                            ("M12 X-coded Ethernet", "M8 A-coded AUX RVC2"), "oak-active", 75, LUX + "oak-d-pro-poe"),
    "OAK 4 D": Camera((144.8, 67.3, 42.5), LUX_SHOP + "oak-4-d", 3,
                      ("M12 X-coded Ethernet", "M8 A-coded AUX RVC4", "USB-C"), "oak4", 75, LUX + "oak-4-d"),
    "OAK 4 D Pro": Camera((144.8, 67.3, 42.5), LUX_SHOP + "oak-4-d-ea", 3,
                          ("M12 X-coded Ethernet", "M8 A-coded AUX RVC4", "USB-C"), "oak4-active", 75, LUX + "oak-4-d"),
    "OAK 4 S": Camera((58.2, 71.2, 58.2), LUX_SHOP + "oak-4-s-ea", 1,
                      ("M12 X-coded Ethernet", "M8 A-coded AUX RVC4", "USB-C"), "oak4", connector_source=LUX + "oak-4-d"),
    "OAK 4 Lite": Camera((111, 31, 40), LUX_SHOP + "oak-4-lite", 3,
                         ("USB-C", "M8 A-coded AUX RVC4"), "oak4", 75, LUX + "oak-4-lite",
                         "USB variant. Body dimensions exclude connectors. PoE is also offered."),
    "RealSense Depth Camera D405": Camera((42, 23, 42), RS, 2, ("USB 3 Micro-B",), "rs", 18),
    "RealSense Depth Camera D415": Camera((99, 20, 23), RS, 3, ("USB-C", "JST SH 9-pin"), "rs-active", 55),
    "RealSense Depth Camera D435i": Camera(None, RS, 3, ("USB-C", "JST SH 9-pin"), "rs-active", 50),
    "RealSense Depth Camera D455": Camera((124, 26, 29), RS, 3, ("USB-C", "JST SH 9-pin"), "rs-active", 95),
    "RealSense Depth Camera D457": Camera((124, 36, 29), D457, 3,
                                          ("FAKRA (GMSL)", "USB-C", "JST SH 9-pin"), "rs-active", 95, D457_PORTS,
                                          "The GMSL comparison table gives the complete peripheral envelope."),
    "RealSense Depth Camera D555": Camera((167, 48, 42), D555, 3, ("RJ45 Ethernet", "USB-C"), "rs-active", 95),
    "A8 mini gimbal camera": Camera(None, GIMBAL + "a8-mini/spec/", 1, ("Ethernet (shell unspecified)", "HDMI (size unspecified)"), "gimbal"),
    "ZR30 gimbal camera (30x optical zoom)": Camera(None, GIMBAL + "zr30/spec/", 1,
                                                    ("Ethernet (shell unspecified)", "HDMI (size unspecified)"), "gimbal",
                                                    connector_source="https://shop.siyi.biz/products/zr30-4k-8mp-ultra-hd-180x-hybrid-30x-optical-gimbal-camera"),
    "ZR10 gimbal camera (10x optical zoom)": Camera((121, 101, 78), GIMBAL + "zr10/spec/", 1,
                                                    ("Ethernet (shell unspecified)",), "gimbal"),
    "ZT6 thermal and colour gimbal": Camera(None, ZT6 + "spec/", 2, ("Ethernet (shell unspecified)", "HDMI (size unspecified)"), "gimbal",
                                           connector_source=ZT6, notes="One visible and one thermal camera. Optical spacing is schematic."),
    "A2 mini FPV gimbal": Camera((65, 43, 50), A2, 1, ("Ethernet (shell unspecified)",), "gimbal"),
    "Phoenix 2": Camera((19, 19, 19), RUNCAM + "runcam-phoenix-2", 1, ("RunCam A/V harness",), "fpv",
                        connector_source=PHOENIX_MANUAL, notes="The current product table lists 19 mm for depth. An older manual illustration shows 20 mm."),
    "Phoenix 2 Special Edition V2": Camera((19, 22, 19), RUNCAM + "runcam-phoenix-2-special-edition",
                                          1, ("RunCam 6-pin A/V harness",), "fpv",
                                          notes="The maker lists a six-pin cable. Its linked manual is for the original Phoenix 2, so the SE V2 pinout is left empty."),
    "Phoenix 2 SPV5": Camera((19, 19, 19), "https://shop.runcam.com/runcam-phoenix-2-spv5-discontinued/", 1, (), "fpv"),
    "Nano 2": Camera((14, 16, 14), RUNCAM + "runcam-nano-2", 1, (), "fpv"),
    "Thumb Pro W": Camera((25.5, 21, 54), RUNCAM + "runcam-thumb-pro-w", 1, ("Micro USB",), "thumb"),
    "Camera Module 3": Camera((25, 11.5, 24), PI, 1, ("15-pin MIPI CSI",), "pcb", connector_source=PI_BRIEF),
    "Camera Module 3 Wide": Camera((25, 12.4, 24), PI, 1, ("15-pin MIPI CSI",), "pcb", connector_source=PI_BRIEF,
                                   notes="Shares the standard PCB outline. The wide lens has a different sourced outer depth."),
}

# Variant -> representative, evidence and scope of the shared geometry.
SHARED = {
    "ZED 2i, narrow lens (4 mm)": ("ZED 2i, wide lens (2.1 mm)", ZED, "Same body, narrow lens option."),
    "ZED X, narrow lens": ("ZED X, wide lens", ZED, "Same body, narrow lens option."),
    "ZED X Mini, narrow lens": ("ZED X Mini, wide lens", ZED, "Same body, narrow lens option."),
    "OAK-D Pro W": ("OAK-D Pro", LUX_SHOP + "oak-d-pro-w", "Same enclosure, wide optics."),
    "OAK-D Pro W PoE": ("OAK-D Pro PoE", LUX_SHOP + "oak-d-pro-w-poe", "Same enclosure, wide optics."),
    "RealSense Depth Camera D435": ("RealSense Depth Camera D435i", RS, "The IMU variant uses the same enclosure."),
    "RealSense Depth Camera D435f": ("RealSense Depth Camera D435i", RS, "Same enclosure. The filter adds about 0.8 mm to depth."),
    "RealSense Depth Camera D435if": ("RealSense Depth Camera D435i", RS, "Same enclosure. The filter adds about 0.8 mm to depth."),
    "RealSense Depth Camera D436": ("RealSense Depth Camera D435i", RS, "Same 90 × 25 × 25 mm enclosure with a different RGB sensor."),
    "RealSense Depth Camera D455f": ("RealSense Depth Camera D455", RS, "Same enclosure. The filter adds about 0.8 mm to depth."),
}

OMITTED = {
    "OAK-D": (LUX + "oak-d", "The original USB OAK-D has no readable manufacturer outer envelope. The Series 2 and PoE bodies are different."),
    "OAK-D W PoE": (LUX + "oak-d-w-poe", "The maker documents the sockets and stereo baseline. The exact W PoE enclosure dimensions were unavailable."),
    "OAK ToF": ("https://shop.luxonis.com/products/oak-tof", "The product page gives interfaces and optics but no reliable outer dimensions. OAK 4 Lite ToF is a different product."),
    "IMX296 colour global shutter camera": (
        "https://www.arducam.com/1-58mp-imx296-color-global-shutter-camera-module-with-m12-lens-for-raspberry-pi.html",
        "The maker gives the 38 × 38 mm board and a 13 mm lens holder. The complete envelope including the M12 lens is unavailable."),
}

SYNC = ("GPIO3", "GPIO4", "GPIO5", "GPIO6", "Z_VSYNC", "LASER_PWM0", "LASER_PWM1", "VDD33V", "GND")
SYNC_D457 = ("DFU_N", "GPIO4", "DSTROBE", "GPIO6", "Z_VSYNC", "LASER_PWM0", "LASER_PWM1", "VDD33V", "GND")
MICRO_B = ("VBUS", "D-", "D+", "ID", "GND", "MicB_SSTX-", "MicB_SSTX+", "GND_DRAIN", "MicB_SSRX-", "MicB_SSRX+")
AUX_RVC2 = ("AUX GPIO 3V3", "FSYNC ISO", "USB D+", "USB D-", "VBUSIN", "Strobe ISO", "Isolated GND", "GND")
AUX_RVC4 = ("GPIO_20/5V_RX", "FSYNC/STROBE_5V", "USB D+", "USB D-", "5V", "GPIO_21/5V_TX", "DET_PIN", "GND")
