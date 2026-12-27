#@title Simulate the Blaze queue { display-mode: "form" }
#@markdown Paste this cell into `train_drone_analyser.ipynb` after **Run extra simulations**, and run it after that cell.
#@markdown Upload the queue files (`0001-....json` from `scripts/aero-analyser/active-learning/queue`) with the folder icon on the left, into the folder named here.
#@markdown If the folder is empty, the cell asks for the files. Each simulation took about 8 minutes on our computer, and Colab may be slower.
#@markdown Turn on `SAVE_TO_DRIVE` in the settings first, or the results are lost when Colab disconnects.
QUEUE_DIR = "/content/queue"  #@param {type:"string"}
#@markdown Stop starting new simulations after this many hours.
QUEUE_HOURS = 8  #@param {type:"number"}
# Uses from the notebook: WORK, KEEP (Set up cell), example() (Run extra simulations cell), and the packed airflow and drone_aero code.
# Each result is saved as {KEEP}/simulations/open-blaze-NNNN.json, family "open", group "train". The retrain cell (Part 2) reads
# every simulations/open-*.json, so run it again afterwards: these drones are then trained on and scored like the random ones.
import glob, json, os, re, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import airflow
from drone_aero import design

os.makedirs(QUEUE_DIR, exist_ok=True)
queue = sorted(glob.glob(f"{QUEUE_DIR}/[0-9][0-9][0-9][0-9]-*.json"))
if not queue and "google.colab" in sys.modules:
    from google.colab import files
    print(f"No queue files in {QUEUE_DIR}. Choose them now (you can pick several at once).")
    for name, data in files.upload().items(): open(f"{QUEUE_DIR}/{os.path.basename(name)}", "wb").write(data)
    queue = sorted(glob.glob(f"{QUEUE_DIR}/[0-9][0-9][0-9][0-9]-*.json"))

def queue_number(path): return int(re.match(r"(\d{4})-", os.path.basename(path))[1])
def saved_as(path): return f"{KEEP}/simulations/open-blaze-{queue_number(path):04d}.json"

def simulate_queued(path, stop_at, iters=110):
    """One queued Blaze design, simulated the way simulate() does a random drone, at the attitude the queue gives."""
    num = queue_number(path)
    out = saved_as(path); folder = f"{WORK}/runs/blaze-{num:04d}"
    if os.path.exists(out) or time.time() > stop_at: return
    q = json.load(open(path)); pitch = float(q["pitch_deg"]); d = design.check(q)      # check() keeps only the design, not pitch_deg or queue
    subprocess.run(["rm", "-rf", folder]); size = airflow.write_model(d, pitch, folder)
    airflow.case(folder, d["speed_ms"], 6, iters, size=size); r = airflow.solve(folder)
    if not r["ok"] or r["iters"] < iters or not .001 < r["drag_area_m2"] < .1 or abs(r["drift_pct"]) > 5: print(f"Blaze {num:04d} ({d['name']}): the simulation did not settle, so it is left out."); return
    json.dump(dict(family="open", group="train", pitch=pitch, cfd=r["drag_area_m2"], minutes=r["minutes"], blaze=dict(name=d["name"], queue_file=os.path.basename(path), queue=q.get("queue")),
                   **example(d, pitch)), open(out, "w"))
    subprocess.run(["rm", "-rf", folder]); print(f"Blaze {num:04d} ({d['name']}): drag area {r['drag_area_m2']:.4f} m², {r['minutes']:.0f} minutes", flush=True)

def safely_queued(path, stop_at):
    try: simulate_queued(path, stop_at)
    except Exception as e: print(f"{os.path.basename(path)}: left out, because it failed ({type(e).__name__}: {e})", flush=True)

if queue:
    mamba = f"{WORK}/micromamba"                                # the same OpenFOAM set-up as Run extra simulations
    if not os.path.exists(f"{WORK}/conda/envs/of"):
        urllib.request.urlretrieve("https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-linux-64", mamba); os.chmod(mamba, 0o755)
        subprocess.run([mamba, "create", "-y", "-q", "-r", f"{WORK}/conda", "-n", "of", "-c", "conda-forge", "openfoam=2412"], check=True)
    airflow.RUN = [mamba, "run", "-r", f"{WORK}/conda", "-n", "of"]
    todo = [p for p in queue if not os.path.exists(saved_as(p))]
    print(f"{len(queue)} queued, {len(queue) - len(todo)} saved already. Simulating {len(todo)}, {os.cpu_count()} at a time.")
    stop_at = time.time() + QUEUE_HOURS*3600
    with ThreadPoolExecutor(os.cpu_count()) as pool: list(pool.map(lambda p: safely_queued(p, stop_at), todo))
    print(f"Done. Saved results: {len(glob.glob(f'{KEEP}/simulations/open-blaze-*.json'))}. Now run Part 2 again to retrain, then save trained_model.json.")
else: print(f"No queue files found in {QUEUE_DIR}, so nothing was simulated.")
