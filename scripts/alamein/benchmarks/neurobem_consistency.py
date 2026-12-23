"""Audit the recorded acceleration against motion channels independently of any motor fit."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile

import neurobem as nb


def measure(archive, testset):
    nb.verify(archive, nb.ARCHIVE_SHA256)
    nb.verify(testset, nb.TESTSET_SHA256)
    with ZipFile(archive) as data:
        train, checks = nb.split(data.namelist(), testset.read_text(encoding="ascii").splitlines())

        def segment(key):
            rows = nb.read_segment(data, key)
            return dict(segment=key, interior_samples=len(rows) - 2,
                        rms_m_s2=round(nb.kinematic_rmse(rows), 6))

        return dict(scope="Diagnostic only. No fit, sample selection or threshold changes.",
                    archive_sha256=nb.ARCHIVE_SHA256, testset_sha256=nb.TESTSET_SHA256,
                    calibration_reference=segment(train[0]),
                    evaluation=[segment(key) for key in checks])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--testset", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(measure(args.archive, args.testset), indent=2, allow_nan=False))
