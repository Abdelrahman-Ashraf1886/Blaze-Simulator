import copy
import json
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run
import library
from weather import degrade


def sweep():
    return dict(status="HNUC", ranges_m=[1., None, None, None], limits_m=[.1,40],
                elevations_rad=[0.], azimuths_rad=[0.,1.,2.,3.], start_us=0,
                column_offset_us=[0,25000,50000,75000],
                mount=dict(position_m=[0,0,.05], sensor_to_flu_xyzw=[0,0,0,1]))


def walker():
    return dict(id="test", type="cylinder", radius=.2, height=2, loop=False,
                path=[dict(positionM=[x,0,1],timeMs=t,yawRad=y)
                      for t,x,y in [(0,-1,3),(100,1,-3),(200,1,-3)]])


class Scenarios(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads((run.HERE/"library.json").read_text(encoding="utf8"))
        cls.world = run.clearance.load()
        library.validate(cls.data, cls.world)

    def test_schema(self):
        for index, changes in [(0,dict(extra=True)),(0,dict(seed=True)),(0,dict(start=[0,1])),
                               (0,dict(goal=[0,1,math.nan])),(0,dict(weather="ice")),
                               (1,dict(id="static")),(1,dict(expected="pass")),
                               (1,dict(gnssOutageMs=[8,3])),(-1,dict(weather="rain",seed=8))]:
            data = copy.deepcopy(self.data)
            data["scenarios"][index].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                library.validate(data,self.world)
        for changes in [dict(replaces=["missing"]),dict(replaces=["alm-Coach_park-1206"]*2),
                        dict(loop=True),dict(halfExtents=[1,0,1]),dict(path=[]),
                        dict(path=[dict(timeMs=1,positionM=[0]*3,yawRad=0)])]:
            data = copy.deepcopy(self.data)
            data["scenarios"][1]["movers"][0].update(changes)
            with self.assertRaisesRegex(ValueError,"scenario"):
                library.validate(data,self.world)

    def test_weather(self):
        d = dict(sweep(),status="HN"*100+"HUC",ranges_m=[1,None]*100+[30,None,None])
        for w in ("fog","dust","rain"):
            a, stats = degrade(d,w,1,2)
            self.assertEqual((a,stats),degrade(d,w,1,2))
            self.assertNotEqual(a,degrade(d,w,1,3)[0])
            self.assertEqual(a["status"][-3:],"UUC")
            self.assertGreater(stats["dropped"],0)
            for before, after, r in zip(d["status"],a["status"],a["ranges_m"]):
                self.assertIn(after,(before,"U"))
                if after == "U":
                    self.assertIsNone(r)
        self.assertEqual(d["ranges_m"][-3],30)

    def test_shift(self):
        m = walker()
        path = run.shifted(m,50)["path"]
        self.assertEqual([p["timeMs"] for p in path],[0,50,100])
        self.assertEqual(path[0]["positionM"],[0,0,1])
        self.assertAlmostEqual(path[0]["yawRad"], math.pi)
        self.assertEqual(run.pose(m,300)[0],[1,0,1])
        m["loop"] = True
        m["path"][-1].update(positionM=[-1,0,1], yawRad=3)
        self.assertEqual(run.pose(run.shifted(m,150),75)[0],[-.5,0,1])

    def test_weather_does_not_erase_a_hit(self):
        grid = run.VoxelMap()
        key = (10,0,10)
        grid.update(set(), {key})
        raw = dict(sweep(), ranges_m=[12,None,None,None])
        scan, _ = degrade(raw,"fog",42,0)
        grid.integrate({"lidar":scan}, run.study.falling_pose([0,0,.95],0))
        self.assertEqual(grid.cells[key],4)
        for score in [3,2,1,0]:
            grid.update({key},set())
            self.assertEqual(grid.cells[key],score)

    def test_combined_requires_each_single(self):
        for name in ("cross","gnss","fog"):
            data = copy.deepcopy(self.data)
            data["scenarios"] = [c for c in data["scenarios"] if c["id"] != name]
            with self.assertRaisesRegex(ValueError,"missing matching single"):
                library.validate(data,self.world)

    def test_held_out_library(self):
        extra = json.loads((run.HERE/"held_out.json").read_text(encoding="utf8"))
        self.assertGreaterEqual(len(extra), 6)
        both = dict(self.data, scenarios=self.data["scenarios"] + extra)
        library.validate(both, self.world)
        self.assertTrue(any(len(c["movers"]) > 1 for c in extra))
        self.assertEqual({m["type"] for c in extra for m in c["movers"]}, {"box", "cylinder"})
        paths = [m["path"] for c in extra for m in c["movers"]]
        self.assertTrue(any(a["positionM"] != b["positionM"] == c["positionM"] != d["positionM"]
                            for p in paths for a, b, c, d in zip(p, p[1:], p[2:], p[3:])))

    def test_between_samples(self):
        # Endpoints clear, midpoint separates centres by 0.4 versus combined radius 0.5.
        j = run.judge(None,[walker()],lambda t:[0,.4,1],0)
        self.assertAlmostEqual(j["sampled_m"],-.1)
        self.assertAlmostEqual(j["timeMs"],50)
        self.assertLessEqual(abs(j["lower_bound_m"]+.1),.002)

    def test_order(self):
        raw = sweep()
        m = walker()
        m["path"] = [dict(positionM=[1.2,0,1],timeMs=0,yawRad=0)]
        events = {}
        run.observe(raw,dict(raw,status="UNUC"),[0,0,.95],0,[m],events,{})
        self.assertEqual(events,dict(inView=0))
        run.observe(raw,raw,[0,0,.95],100,[m],events,{})
        case = dict(id="order",start=[0,0,1.79],goal=[2,0,1.79],seed=1,weather="clear",gnssOutageMs=[200,400])
        # First sweep has no usable hits. Second sweep coincides with fix loss.
        result = run.replay(case,lambda p,t: dict(raw,status="UUUU",ranges_m=[None]*4)
                            if not t else raw,lambda *args:dict(sampled_m=1,lower_bound_m=1))
        events.update(result["events"])
        self.assertEqual(list(events),["inView","detection","decision","stop"])
        self.assertEqual(list(events.values()),sorted(events.values()))
        self.assertEqual(result["outcome"],"protective-land")

    def test_isolation_and_repeat(self):
        case = dict(id="isolation",start=[0,0,1.79],goal=[0,.5,1.79],seed=42,weather="rain",gnssOutageMs=None)

        def trial(x):
            truth = run.clearance.World([dict(id="wall",type="box",center=[x,0,1],size=[1]*3)])
            return run.replay(case,lambda p,t:sweep(),
                              lambda path,ms,*args:run.judge(truth,[],path,ms))

        a,b = trial(3),trial(5)
        self.assertEqual(run.digest(a),run.digest(trial(3)))
        self.assertNotEqual(a["nearest"],b["nearest"])
        for row in a["log"]+b["log"]:
            row.pop("clearance")
        self.assertEqual(a["log"],b["log"])
        self.assertEqual(a["outcome"],"completed")

    def test_predictive_timeout_and_land_priority(self):
        case = dict(id="wait", start=[0,0,1.79], goal=[0,2,1.79], seed=42,
                    weather="clear", gnssOutageMs=None)

        def read(pos, ms):
            # A surface oscillates near the route, outside the occupancy envelope.
            x = 1.05 if ms % 200 else 1.15
            az = [i * .025 for i in range(-5, 6)]
            return dict(sweep(), status="H"*len(az), column_offset_us=[0]*len(az),
                        azimuths_rad=az, ranges_m=[x / math.cos(a) for a in az])

        def trial(distance):
            return run.replay(case, read, lambda *args: dict(sampled_m=distance, lower_bound_m=distance),
                              predict=True)

        first = trial(1.)
        self.assertEqual(first["outcome"], "safe-stop")
        self.assertEqual(first["events"]["waitTimeout"], run.motion.WAIT_MS)
        self.assertLess(first["events"]["predictionBrake"], first["events"]["stop"])
        self.assertEqual(run.digest(first), run.digest(trial(1.)))
        case["movers"] = [walker()]
        case["expected"] = "collision"
        other = trial(2.)
        for row in first["log"] + other["log"]:
            row.pop("clearance")
        self.assertEqual(first["log"], other["log"])
        case["gnssOutageMs"] = [1000, 1500]
        landed = trial(1.)
        self.assertEqual(landed["outcome"], "protective-land")
        self.assertTrue(all(row["mode"] == "land" for row in landed["log"] if row["ms"] >= 1000))
        self.assertEqual(trial(-.1)["outcome"], "collision")

    def test_evade_static_weather_and_position_priority(self):
        case = dict(id="test", start=[0,0,1.79], goal=[0,.3,1.79], seed=42,
                    weather="clear", gnssOutageMs=None)
        def trial(distance, moving):
            def read(pos, ms):
                # A wall perpendicular to x. Sweep headings are fixed in the map.
                x = max(.9, 1.7 - (.001*ms if moving else 0.))
                angles = [i*.025 for i in range(-6, 7)]
                return dict(sweep(), status="H"*len(angles), column_offset_us=[0]*len(angles),
                            azimuths_rad=angles, ranges_m=[x/math.cos(a) for a in angles])
            return run.replay(case, read, lambda *args: dict(sampled_m=distance, lower_bound_m=distance),
                              policy="evade")

        for weather in ("clear", "fog", "dust", "rain"):
            case["weather"] = weather
            result = trial(1., False)
            self.assertEqual(result["outcome"], "completed")
            self.assertFalse(any("choice" in row for row in result["log"]))
        case.update(weather="clear", gnssOutageMs=[300, 500])
        first = trial(1., True)
        self.assertEqual(first["events"]["evasion"], 200)
        self.assertEqual(first["outcome"], "protective-land")
        self.assertTrue(all(row["mode"] == "land" and "choice" not in row
                            for row in first["log"] if row["ms"] >= 300))
        case.update(movers=[walker()], expected="collision", id="irrelevant")
        second = trial(2., True)
        for row in first["log"] + second["log"]:
            row.pop("clearance")
        self.assertEqual(first["log"], second["log"])
        case["gnssOutageMs"] = [200, 500]
        lost = trial(1., True)
        self.assertTrue(lost["log"][1]["tracks"])
        self.assertNotIn("evasion", lost["events"])
        self.assertTrue(all(row["mode"] == "land" for row in lost["log"][1:]))
