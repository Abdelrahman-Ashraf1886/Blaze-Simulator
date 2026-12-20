"""Visualize the first two delivered GPS samples using the flight_pair.py recording."""
import argparse
import csv
import json
from pathlib import Path

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

OUTPUT = ROOT / 'documentation/alamein/evidence/P01-sensor-timing.png'


def plot(folder):
    report = json.loads((folder / 'report.json').read_text(encoding='utf-8'))
    if report['schema'] != 'blaze.alamein.command-gap/1' or report['dt_s'] != 0.001:
        raise ValueError('Expected a 1 kHz command-gap recording')
    with (folder / 'after.csv').open(encoding='utf-8', newline='') as source:
        rows = [row for row in csv.DictReader(source) if float(row['tick']) <= 400]
    deliveries = {}
    for row in rows:
        if row['sensor.gps.position.z']:
            acquired = int(float(row['sensor.gps.acquiredStep']))
            delivered = int(float(row['sensor.gps.deliveredStep']))
            deliveries.setdefault(acquired, (delivered, int(row['tick'])))
    if len(deliveries) != 2:
        raise ValueError('Expected two GPS deliveries in the first 400 ms')

    fig = plt.figure(figsize=(12, 5.7), dpi=140, facecolor='white')
    fig.text(.055, .91, 'BLAZE    /    ALAMEIN      •      P01     SENSOR TIMING', color=TEAL, weight='bold')
    fig.text(.055, .80, 'When was this GPS reading taken?', color=INK, weight='bold', fontsize=23)
    fig.text(.055, .73, 'Same simulated flight. The legacy log shows the first row with a fix. '
             'Optional timing fields reveal the two earlier events.', color=MUTED, fontsize=11)
    ax = fig.add_axes([.205, .24, .74, .425])
    ax.set_xlim(-16, 416)
    ax.set_ylim(-.5, 2.5)
    ax.set_xticks(range(0, 401, 50))
    ax.set_yticks([2, 1, 0], ['Before   /   First log row', 'After   /   Acquisition', 'After   /   Delivery'])
    ax.set_xlabel('Simulation time (ms)', color=MUTED, labelpad=9)
    ax.tick_params(length=0, pad=9, labelsize=10, colors=INK)
    ax.spines[:].set_visible(False)
    ax.grid(color='#e1e8ef', linewidth=.9)
    for start, (end, logged) in deliveries.items():
        ax.plot([start, end, logged], [1, 0, 2], color='#acc4d1', linewidth=1.4, zorder=2)
        for x, y, color in [(logged, 2, BLUE), (start, 1, TEAL), (end, 0, TEAL)]:
            ax.scatter(x, y, color=color, s=68, zorder=3)
            ax.annotate(f'{x} ms', (x, y), xytext=(10, -4), textcoords='offset points',
                        color=color, weight='bold', fontsize=11)
    start, (end, logged) = next(iter(deliveries.items()))
    fig.text(.055, .06, f'First fix    /    {end-start} ms sensor delay   +   {logged-end} ms until the next log row',
             color=INK, fontsize=12, weight='bold')
    fig.text(.945, .06, 'Blaze flight.session    •    100 Hz recording', ha='right', color=MUTED)
    OUTPUT.parent.mkdir(exist_ok=True, parents=True)
    fig.savefig(OUTPUT)
    plt.close(fig)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    plot(parser.parse_args().folder)
