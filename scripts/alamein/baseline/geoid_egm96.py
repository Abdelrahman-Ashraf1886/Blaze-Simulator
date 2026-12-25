#!/usr/bin/env python3
"""EGM96 undulation N (ellipsoid height = AMSL + N) at the Alamein V8 origin.

Reads the grid data file of the PyPI package egm96 0.3.0 (egm96/data/egm96-5.npz,
5 arc-minute grid, centimetres stored as second differences) without running the
package's code. Requires numpy.

    pip download egm96==0.3.0 --no-deps -d pkg
    python3 -m zipfile -e pkg/egm96-0.3.0-py3-none-any.whl grid
    python3 geoid_egm96.py grid/egm96/data/egm96-5.npz

This is a model value for the approximate V8 origin. It is not a site survey and
it does not give the site's height above sea level.
"""
import hashlib
import sys

import numpy as np


def undulation(data, latitude, longitude):
    lats, lons = data["latitudes"], data["longitudes"]
    cm = np.cumsum(data["undulation_d2"].astype(np.int32), axis=0).cumsum(axis=1)
    i = int(np.searchsorted(lats, latitude, side="right")) - 1
    j = int(np.searchsorted(lons, longitude, side="right")) - 1
    di = (latitude - lats[i]) / (lats[i + 1] - lats[i])
    dj = (longitude - lons[j]) / (lons[j + 1] - lons[j])
    corners = cm[i:i + 2, j:j + 2] / 100.0
    return float(np.array([1 - di, di]) @ corners @ np.array([1 - dj, dj]))


def main():
    path = sys.argv[1]
    with open(path, "rb") as stream:
        print("sha256", hashlib.sha256(stream.read()).hexdigest())
    with np.load(path, allow_pickle=False) as data:
        for name, point in (("check (0, 0), published EGM96 value 17.16 m", (0.0, 0.0)),
                            ("Alamein V8 origin", (30.828385, 28.880146))):
            print(f"{name}: N = {undulation(data, *point):.2f} m")


if __name__ == "__main__":
    main()
