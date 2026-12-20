"""Plot the flight_pair.py output directory with Matplotlib, without rerunning Blaze."""
import argparse
import csv
import json
import math
from pathlib import Path

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

OUTPUT = ROOT / 'documentation/alamein/evidence/P00-command-gap.png'


def plot(folder):
    report = json.loads((folder / 'report.json').read_text(encoding='utf-8'))
    if report['schema'] != 'blaze.alamein.command-gap/1':
        raise ValueError('Expected flight_pair.py command-gap report')
    dt = report['dt_s']
    start, end = [t * dt for t in report['gap_ticks']]
    switch = report['first_changed_input_tick'] * dt
    timeout = dt * report['timeout_ticks']
    if not switch - timeout < start < switch < end:
        raise ValueError('Invalid timeout or loss interval')

    fig = plt.figure(figsize=(13, 7), dpi=145, facecolor='white')
    fig.text(.05, .93, 'BLAZE    /    ALAMEIN      •      P00     FLIGHT SESSION',
             color=TEAL, fontsize=10, weight='bold')
    fig.text(.05, .852, 'Peak height during command loss and recovery',
             fontsize=21, color=INK, weight='bold')
    fig.text(.05, .792, f'Simulated packet loss from {start:.2f} to {end:.2f} s. '
             f'The last packet arrived at {switch-timeout:.2f} s. Both policies use the same Blaze engine.',
             fontsize=11, color=MUTED)
    full, zoom = [fig.add_axes([left, .275, .385, .33]) for left in (.075, .565)]
    for ax, title in [(full, 'Flight and landing'), (zoom, 'Outage and recovery')]:
        fig.text(ax.get_position().x0, .665, title, fontsize=14, weight='bold', color=INK)
        ax.set_xlabel('Simulation time (s)', color=MUTED, labelpad=8)
        ax.set_ylabel('Centre of mass height (m)', color=MUTED, labelpad=6)
        ax.tick_params(length=0, pad=6, labelsize=9, colors=MUTED)
        ax.grid(axis='y', color='#dee6eb', linewidth=.9)
        ax.spines[:].set_visible(False)
        ax.axvspan(start, end, color='#fdf0d8', zorder=0)
    full.set_ylim(0, 2.8)
    zoom.set_xlim(start - .6, end + 1)
    zoom.set_ylim(1.4, 2.72)
    zoom.axvline(switch, color=TEAL, lw=1, ls=':')
    zoom.text(switch + .03, 2.61, f'Hold at {switch:.2f} s', color=TEAL, fontsize=9)
    zoom.set_xticks([start - .5, start, start + .5, end, end + .5, end + 1])
    peaks = []
    for name, color, label, style in [
        ('before', BLUE, 'Before   /   Keep the last climb command', '-'),
        ('after', TEAL, f'After   /   Hold {timeout*1000:.0f} ms after the last packet', '--'),
    ]:
        with (folder / f'{name}.csv').open(encoding='utf-8', newline='') as f:
            rows = [(int(r['tick']) * dt, float(r['state.com.z'])) for r in csv.DictReader(f)]
        if len(rows) != report[name]['samples'] or not all(math.isfinite(z) for _, z in rows):
            raise ValueError(f'Incomplete {name} trace')
        t, height = max((p for p in rows if start <= p[0] <= end + 1), key=lambda p: p[1])
        if not math.isclose(height, report[name]['gap_peak_m']):
            raise ValueError(f'{name} peak does not match the report')
        peaks.append(height)
        for ax in (full, zoom):
            ax.plot(*zip(*rows), color=color, linewidth=2.3, linestyle=style, label=label)
        zoom.scatter(t, height, color=color, edgecolors='white', s=60, zorder=4)
        zoom.annotate(f'{height:.3f} m', xy=(t, height), xytext=(10, 6 if name == 'before' else -21),
                      textcoords='offset points', color=color, fontsize=11, weight='bold')
    full.set_xlim(0, rows[-1][0])
    full.legend(loc='upper left', bbox_to_anchor=(-.02, -.26), frameon=False, fontsize=10,
                labelcolor='linecolor', handlelength=3)
    fig.text(.565, .15, f'Peak height difference    {peaks[0]-peaks[1]:.3f} m',
             color=INK, fontsize=13, weight='bold')
    fig.text(.565, .111, 'Peak window extends 1 s beyond packet recovery.', color=MUTED, fontsize=10)
    fig.add_artist(plt.Line2D([.05, .95], [.08, .08], color='#dee6eb'))
    fig.text(.05, .037, 'Source   /   Blaze flight.session     •     Seed ' + str(report['seed']),
             color=MUTED, fontsize=9)
    fig.text(.95, .037, 'Benchmark policies only. No autopilot firmware or real aircraft.',
             ha='right', color=MUTED, fontsize=9)
    OUTPUT.parent.mkdir(exist_ok=True, parents=True)
    fig.savefig(OUTPUT)
    plt.close(fig)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path, help='Output directory from flight_pair.py')
    plot(parser.parse_args().folder)
