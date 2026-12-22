# Headless Engine Benchmark

Motors are idle throughout all runs; this benchmark is not a flight.

- OS: Windows 11 (AMD64)
- CPU: Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz (12 logical CPUs)
- RAM: 15.8 GiB
- Python: 3.11.9
- Simulated time per run: 10.000 s (10000 ticks), repeated 3 times

| Case | Wall (s) | First line (ms) | RTF | Events | Lidar | Output (KiB) | Worst lidar p99 (ms) | Peak RSS (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sensors | 0.328 | 44.4 | 35.05x | 3598 | 0 | 785.2 | n/a | 11.0 |
| ring | 0.360 | 49.4 | 32.16x | 3598 | 100 | 953.8 | 5.04 | 11.0 |
| scan16 | 3.230 | 47.5 | 3.15x | 3598 | 100 | 12805.7 | 38.97 | 11.3 |
| empty | 0.244 | 24.9 | 46.18x | 3598 | 0 | 791.3 | n/a | 7.1 |

## Ten simulated minutes

One continuous run of the 16-channel case covered 600 s and 6,000 scans. Working memory stayed between 10.61 and 11.21 MiB and private memory ended at 5.18 MiB, so there was no growth. The run averaged 2.60 times real time while other jobs used the PC. It ran as fast as it could, so it is not the paced T15.2 test with cameras.

![Memory and speed over ten simulated minutes](evidence/P15-ten-minutes.png)

## Not measured here

- viewer frame rate
- stereo images
- paced 10-minute run with cameras (T15.2)
- Linux
- clean install

Repeat with `python scripts/alamein/release/headless_bench.py --seconds 10 --out <new folder>`.
