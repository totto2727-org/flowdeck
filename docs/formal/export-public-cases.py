"""Emit portable request scenarios and FSL-oracle checkpoints. No application imports."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parent


def action(name, **params):
    return {"action": name, "params": params}


def checkpoints(*signals):
    return [action("checkpoint", e=e) for e in signals]


def command(op, start, signals, finish="respond"):
    return (op, [start, *checkpoints(*signals), action(finish)])


def read(op):
    return op, [action("read", r=op)]


empty_and_invalid = [
    read("Catalog"), read("ListRuns"), read("Detail"), ("Resume", [action("resume")]),
    *[(b, [action("reject", b=b)]) for b in (
        "BrowserOriginPost", "MalformedRunId", "InvalidCreateInput", "UnregisteredWorkflow")],
]
terminal_retry = ("Resume", [action("resume")])
pi_create = command("Development", action("create", p="Development"), ("Allocate", "SubmitAccepted"))
pi_poll = ("Poll", [action("resume"), action("receiptRunning"), action("respond")])
pi_advance = command("FinishImplementation", action("resume"), ("ReceiptSucceeded", "Allocate", "SubmitAccepted"))
pi_complete = command("FinishVerification", action("resume"), ("ReceiptSucceeded", "SessionCompleted"))
pi_fail = command("ForgetReceipt", action("resume"), ("TurnFailed",))
demo_finish = command("Resume", action("resume"), ("Approve", "Published"))
scenarios = {
    **{pin: [*empty_and_invalid, command(pin, action("create", p=pin), ("Allocate", "Prepared")),
             read("Detail"), read("ListRuns"), demo_finish, terminal_retry, read("Detail")]
       for pin in ("DemoV1", "DemoV2")},
    "lost-dispatch": [("FailCreate", [action("initialSaveFailed")]), ("LoseStart", [action("create", p="DemoV1"), action("interrupt", f="BindingLoss")]),
                      read("ListRuns"), read("Detail"), command("Resume", action("resume"), ("Allocate", "Prepared")),
                      demo_finish, terminal_retry],
    "pi-success": [pi_create, pi_poll, pi_advance, pi_poll, pi_complete, terminal_retry],
    "pi-missing-implementation": [pi_create, pi_fail, terminal_retry],
    "pi-missing-verification": [pi_create, pi_advance, pi_fail, terminal_retry],
}


def run(exe, *args):
    return json.loads(subprocess.check_output([exe, *args], text=True))


def export(exe, out):
    spec = ROOT / "public-run-lifecycle.fsl"
    result = {}
    with tempfile.TemporaryDirectory() as work:
        trace = Path(work) / "trace.json"
        for name, requests in scenarios.items():
            events, result[name] = [], []
            for op, steps in requests:
                writes = []
                for step in steps:
                    events.append(step)
                    trace.write_text(json.dumps(events))
                    replay = run(exe, "replay", spec, "--trace", trace)
                    if replay["result"] != "conformant" or replay["steps_checked"] != len(events):
                        raise ValueError((name, op, replay))
                    state = replay["final_state"]
                    if step["action"] in ("create", "checkpoint"):
                        writes.append(state)
                result[name].append({"op": op, "actions": steps, "writes": writes, "after": state})
    admissions = run(exe, "conformance", ROOT / "frontend-admission.fsl", "--depth", "1")
    out.write_text(json.dumps({"scenarios": result, "admissions": [
        v["outcome"]["state"] for v in admissions["vectors"] if v["state"] == "s0"
    ]}, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fslc", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    export(args.fslc, args.output)
