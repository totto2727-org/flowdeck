"""Compare compiler witnesses with public local workflow observations; no application imports."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
import uuid

ROOT = Path(__file__).resolve().parents[1]
DEMO, REVIEW = "demo-workflow", "review-pipeline"
TEN, FIFTEEN = "demo-every-10-seconds", "demo-every-15-seconds-overlap"
WIDE, COMBINING = "界" * 80, "e\u0301" * 40  # 80 scalars, unlike UTF-8 bytes or grapheme count.


def demo(label, ms):
    return {"label": label, "step_delay_ms": ms}


def review(subject, reviewer):
    return {"subject": subject, "reviewer": reviewer}


# Raw inputs and expected profiles are separate tables. Do not trim/validate the raw inputs here.
RAW_DEMO = {"DemoDefault": demo("manual branch run", 350), "DemoTrim": demo("\u3000fixed\t", 100),
            "DemoWide": demo(COMBINING, 2000), "DemoBlank": demo("\u3000\t", 100), "DemoLong": demo(" " + WIDE, 100),
            "DemoLow": demo("ok", 99), "DemoHigh": demo("ok", 2001), "DemoFraction": demo("ok", 100.5),
            "DemoShape": review("x", "y"), "DemoExtra": {**demo("ok", 100), "ignored": True}}
RAW_REVIEW = {"ReviewDefault": review("release candidate", "local operator"), "ReviewTrim": review("\trelease\u3000", " Lin "),
              "ReviewWide": review(WIDE, COMBINING), "SubjectBlank": review("\u3000", "Lin"), "ReviewerBlank": review("ok", "\t"),
              "SubjectLong": review(" " + WIDE, "Lin"), "ReviewerLong": review("ok", COMBINING + " "),
              "ReviewShape": demo("wrong form", 100), "ReviewExtra": {**review("ok", "Lin"), "ignored": 1}}
SCHEDULES = {"Ten": TEN, "Fifteen": FIFTEEN, "Unregistered": "review-pipeline"}
PROFILES = {"ManualBranch": (demo("manual branch run", 350), "manual branch run · 350 ms", 350),
            "TrimmedDemo": (demo("fixed", 100), "fixed · 100 ms", 100),
            "WideDemo": (demo(COMBINING, 2000), f"{COMBINING} · 2000 ms", 2000),
            "Release": (review("release candidate", "local operator"), "release candidate · reviewer local operator", 250),
            "TrimmedReview": (review("release", "Lin"), "release · reviewer Lin", 250),
            "WideReview": (review(WIDE, COMBINING), f"{WIDE} · reviewer {COMBINING}", 250),
            "Scheduled": (demo("scheduled heartbeat", 250), "scheduled heartbeat · 250 ms", 250),
            "Overlapping": (demo("overlapping heartbeat", 250), "overlapping heartbeat · 250 ms", 250)}
ORIGINS = {"Manual": ["manual"], "CronTen": ["cron", TEN], "CronFifteen": ["cron", FIFTEEN]}


def portable_name(value, separator):
    return re.sub(r"(?<!^)([A-Z])", separator + r"\1", value).lower()


def template(trace):
    return [(portable_name(s["last"], "_"), None if s["edge"] == "NoEdge" else portable_name(s["edge"], "-"), s["parity"])
            for s in (t["state"] for t in trace if t.get("action", {}).get("name") == "finish")]


def token(raw):
    value = uuid.UUID(raw)
    assert value.version == 4 and str(value) == raw, raw
    return value


def demo_witness(observation):
    # Use the chooser's own token, not its selected flag, chosen edge or path node.
    chooser = observation["terminal"]["steps"][1]["payload"]["task_token"]
    return "DemoOdd" if token(chooser).int & 1 else "DemoEven"


def catalog(observed, paths):
    defs = {item["id"]: item for item in observed["definitions"]}
    assert set(defs) == {DEMO, REVIEW} and len(observed["definitions"]) == 2
    for wf, witnesses, default, name, limits in [
        (DEMO, ("DemoEven", "DemoOdd"), "ManualBranch", "Branch and converge", [30, 9000, 5, 300]),
        (REVIEW, ("ReviewLinear",), "Release", "Review pipeline", [20, 6000, 5, 300]),
    ]:
        actual = defs[wf]
        assert (actual["name"], actual["limits"], actual["default"]) == (name, limits, PROFILES[default][0])
        nodes, edges = set(), set()
        for witness in witnesses:
            path = paths[witness]
            assert actual["start"] == path[0][0]
            nodes.update(n for n, _, _ in path)
            edges.update((edge, node, nxt) for (node, edge, _), (nxt, _, _) in zip(path, path[1:]))
        assert sorted((n["id"], n["label"]) for n in actual["nodes"]) == sorted((n, n.replace("_", " ").capitalize()) for n in nodes)
        assert sorted((e["id"], e["from"], e["to"]) for e in actual["edges"]) == sorted(edges)
    assert observed["schedules"] == [
        {"workflow_id": DEMO, "schedule_id": TEN, "cron_expression": "*/10 * * * * *", "input_summary": "scheduled heartbeat · 250 ms", "overlap": "ApplicationDefault"},
        {"workflow_id": DEMO, "schedule_id": FIFTEEN, "cron_expression": "*/15 * * * * *", "input_summary": "overlapping heartbeat · 250 ms", "overlap": {"Explicit": "AllowOverlap"}}]


def compare(sample, state, obs, paths):
    wf = REVIEW if sample in RAW_REVIEW else DEMO
    assert obs["quiet"]
    if state["stage"] != "Active":
        assert obs["error"] == state["stage"] and obs["rows"] == 0, (sample, obs)
        if state["stage"] == "UnknownSchedule":
            assert obs["message"] == f"unknown schedule: {SCHEDULES[sample]}"
        else:
            assert obs["message"].startswith(f"invalid run input: {wf}:")
            diagnostic = {"DemoBlank": "must not be blank", "DemoLong": "length is greater than 80",
                          "DemoLow": "lower than 100", "DemoHigh": "greater than 2000", "DemoFraction": "expected u64",
                          "DemoShape": "unknown field", "DemoExtra": "unknown field `ignored`",
                          "SubjectBlank": "subject: must not be blank", "ReviewerBlank": "reviewer: must not be blank",
                          "SubjectLong": "subject: length is greater than 80", "ReviewerLong": "reviewer: length is greater than 80",
                          "ReviewShape": "unknown field", "ReviewExtra": "unknown field `ignored`"}[sample]
            assert diagnostic in obs["message"], (sample, obs["message"])
        return None
    assert obs["rows"] == 1
    start, end = obs["start"], obs["terminal"]
    run_id = str(token(start["id"]))
    payload, summary, ms = PROFILES[state["input"]]
    choice = "ReviewLinear" if wf == REVIEW else demo_witness(obs)
    path = paths[choice]
    nodes = [n for n, _, _ in path]
    edges = [e for _, e, _ in path if e]
    common = {"id": run_id, "workflow": wf, "trigger": ORIGINS[state["origin"]], "input": payload, "summary": summary, "consistentDuration": True}
    assert start["node"] == portable_name(state["current"], "_") and state["depth"] == 0
    assert start == {**common, "status": "running", "node": nodes[0], "edge": None, "nodes": [], "edges": [], "route": nodes[0], "steps": [], "finished": False, "seconds": None}
    assert {k: v for k, v in end.items() if k not in ("steps", "seconds")} == {
        **common, "status": "completed", "node": nodes[-1], "edge": edges[-1], "nodes": nodes,
        "edges": edges, "route": " -> ".join(nodes), "finished": True}, (sample, nodes, end["nodes"])
    assert len(end["steps"]) == len(path) == len(obs["atEntry"])
    events = [["start"]]
    branch_token = None
    seen = {run_id}
    for i, ((node, edge, parity), step, entry) in enumerate(zip(path, end["steps"], obs["atEntry"])):
        own = str(token(step["payload"]["task_token"]))
        assert own not in seen
        seen.add(own)
        if node == "choose_route":
            branch_token = own
        position = {"node": node, "step": i + 1, "index": i, "execution": 1, "consistentDuration": True}
        expected = {**position, "edge": edge, "finished": True, "status": "completed",
                    "output": f"{node} complete for {summary}: {own}",
                    "payload": {"input": payload, "task_token": own, "branch_token": branch_token,
                                "branch_selected": {"Unset": None, "Odd": False, "Even": True}[parity]}}
        assert {k: v for k, v in step.items() if k != "seconds"} == expected, (sample, node, step, expected)
        # Tokio timers have millisecond resolution. Wall-clock durations are observations on this host.
        assert step["seconds"] >= (ms - 1) / 1000, (sample, node, step["seconds"], ms)
        # Delivery is not a snapshot. A later read may already see this completed step.
        running = {**position, "edge": None, "finished": False, "status": "running", "output": None,
                   "seconds": None, "payload": {"input": payload}}
        assert entry in (running, step), (sample, node, entry)
        events.extend((["enter", node, i + 1], ["leave", node, i + 1, edge]))
    events.append(["complete"])
    assert obs["events"] == [[run_id, wf, fields] for fields in events]
    assert end["seconds"] >= len(path) * (ms - 1) / 1000
    return choice


def fixture(sample):
    if sample in SCHEDULES:
        return {"kind": "Schedule", "id": SCHEDULES[sample]}
    if sample in RAW_DEMO:
        return {"kind": "Manual", "workflow": DEMO, "input": RAW_DEMO[sample]}
    return {"kind": "Manual", "workflow": REVIEW, "input": RAW_REVIEW[sample]}


def collect(samples):
    subprocess.run(["cargo", "build", "--locked", "--example", "local_builtins_observer"], cwd=ROOT, check=True)
    binary = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve() / "debug/examples/local_builtins_observer"

    def call(body):
        return json.loads(subprocess.run([binary], input=json.dumps(body), capture_output=True, text=True, check=True, timeout=40).stdout)

    with ThreadPoolExecutor(max_workers=6) as workers:
        rows = {s: [v] for s, v in zip(samples, workers.map(lambda s: call(fixture(s)), samples))}
    # No production injection point for UUID generation. Never report an unobserved branch as exercised.
    for _ in range(31):
        if {demo_witness(o) for o in rows["DemoTrim"]} == {"DemoEven", "DemoOdd"}:
            break
        rows["DemoTrim"].append(call(fixture("DemoTrim")))
    return {"catalog": call({"kind": "Catalog"}), "cases": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("proof", type=Path)
    io = parser.add_mutually_exclusive_group()
    io.add_argument("--write", type=Path, help="keep the observed public transcript")
    io.add_argument("--read", type=Path, help="check an existing or independent transcript instead of running Rust")
    args = parser.parse_args()
    proof = json.loads(args.proof.read_text())
    assert __debug__ and proof["spec"] == "LocalBuiltins" and proof["closure"] and proof["result"] == "proved" and not proof["warnings"]
    cases = proof["reachables"]
    declared = re.findall(r"^  reachable (\w+)", (ROOT / "docs/formal/local-builtins.fsl").read_text(), re.M)
    assert set(cases) == set(declared)
    paths = {key: template(cases[key]["witness"]) for key in ("DemoEven", "DemoOdd", "ReviewLinear")}
    starts = {}
    for case in cases.values():
        trace = case["witness"]
        assert 0 < case["witnessed_at_step"] == len(trace) - 1
        action, state = trace[1]["action"], trace[1]["state"]
        sample = action["params"]["s"]
        assert state["sample"] == sample and action["name"] == ("fire" if sample in SCHEDULES else "launch")
        assert starts.setdefault(sample, state) == state
    assert set(starts) == set(RAW_DEMO) | set(RAW_REVIEW) | set(SCHEDULES)
    obs = json.loads(args.read.read_text()) if args.read else collect(sorted(starts))
    if args.write:
        args.write.write_text(json.dumps(obs, ensure_ascii=False, indent=2) + "\n")
    catalog(obs["catalog"], paths)
    assert set(obs["cases"]) == set(starts)
    hit = set()
    running_reads = 0
    for sample, state in starts.items():
        observations = obs["cases"][sample]
        assert observations
        for record in observations:
            choice = compare(sample, state, record, paths)
            if sample == "DemoTrim":
                hit.add(choice)
            running_reads += sum(step["status"] == "running" for step in record.get("atEntry", []))
    assert hit == {"DemoEven", "DemoOdd"}, "inconclusive: both real UUID parities were not observed for the manual fixture"
    assert running_reads > 0, "inconclusive: no running step payload was observed"
    print(f"Matched {len(cases)} compiler witnesses, {sum(map(len, obs['cases'].values()))} native outcomes, both demo branches, {running_reads} running reads.")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("assertions must be enabled")
    main()
