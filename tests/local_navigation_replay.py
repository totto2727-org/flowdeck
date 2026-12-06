"""Replay LocalNavigation compiler witnesses through native HTTP. Requires Python 3.9+."""

from contextlib import contextmanager
from html.parser import HTMLParser
from http.client import HTTPConnection
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DEMO = "demo-workflow"
REVIEW = "review-pipeline"
D = f"/workflows/{DEMO}/runs/"
R = f"/workflows/{REVIEW}/runs/"
FULL = "?history_workflow=review-pipeline&history_trigger=cron&history_status=completed"
STATUS = "?history_status=completed"
SUFFIX = {"Clear": "", "Triple": FULL, "Status": STATUS}
RAW = {"Bare": "", "Full": FULL, "StatusOnly": STATUS,
       "Reordered": "?history_status=%63ompleted&other=x&history_trigger=cron&history_workflow=review-pipeline",
       "Mixed": "?history_trigger=Manual&history_status=completed&history_workflow=unknown",
       "AllNoise": "?history_status=all&other=x&history_trigger=Manual&history_workflow=unknown"}
SIGNALS = {"Clear": ("all", "all", "all"), "Triple": (REVIEW, "cron", "completed"),
           "Status": ("all", "all", "completed")}
KEYS = ("historyWorkflowFilter", "historyTriggerFilter", "historyStatusFilter")


@contextmanager
def native_host():
    # The CLI bundles binary targets, not Cargo examples. Give it a disposable manifest
    # and the actual sources. Asset declarations depend on target name and source path.
    scratch = ROOT / "tmp/local-navigation"
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as temp:
        stage = Path(temp)
        for name in ("src", "crates", "examples", "build.rs", "rust-toolchain.toml"):
            (stage / name).symlink_to(ROOT / name)
        shutil.copy(ROOT / "Cargo.lock", stage)
        manifest = (ROOT / "Cargo.toml").read_text().replace("[package]\n", "[package]\nautoexamples = false\n", 1)
        (stage / "Cargo.toml").write_text(manifest + '\n[[bin]]\nname = "local_navigation_host"\npath = "examples/local_navigation_host.rs"\n')
        target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve()
        target.mkdir(parents=True, exist_ok=True)
        (stage / "target").symlink_to(target)
        env = {**os.environ, "CARGO_TARGET_DIR": str(target)}
        assets = stage / "assets"
        binary = stage / "host"
        with (target / "local-navigation-build.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            subprocess.run(["cargo", "build", "--locked", "--bin", "local_navigation_host"], cwd=stage, env=env, check=True)
            subprocess.run(["topcoat", "asset", "bundle", "--bin", "local_navigation_host", "--out", str(assets)], cwd=stage, env=env, check=True)
            shutil.copy2(target / "debug/local_navigation_host", binary)
        assert (stage / "Cargo.lock").read_bytes() == (ROOT / "Cargo.lock").read_bytes()
        yield [binary, assets]


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.tags = []
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    def all(self, tag, **attrs):
        return [a for t, a in self.tags if t == tag and all(a.get(k) == v for k, v in attrs.items())]

    def one(self, tag, **attrs):
        [result] = self.all(tag, **attrs)
        return result


def document(html, view, filters, rows):
    page = Page(html)
    selected = REVIEW if view == "ReviewIdle" else DEMO
    run_id = {"One": 0, "Two": 1}.get(view)
    run_id = rows[run_id]["id"] if run_id is not None else ""
    base = R if selected == REVIEW else D
    default_input = ({"label": "manual branch run", "step_delay_ms": 350} if selected == DEMO
                     else {"subject": "release candidate", "reviewer": "local operator"})
    signals = json.loads(page.one("body")["data-signals"])
    assert signals == {"selectedWorkflowId": selected, "selectedRunId": run_id,
                       "selectedTraceKind": "node", "selectedTraceId": "complete" if run_id else "",
                       "selectedStepId": "5" if run_id else "", "traceFollowLatest": True,
                       **dict(zip(KEYS, SIGNALS[filters])), "input": default_input, "requestMessage": ""}, signals
    [launcher] = [a for a in page.all("form") if "data-on:submit" in a]
    assert launcher["data-on:submit"] == "@post('/actions/runs')" and launcher["data-workflow-id"] == selected
    assert {a["data-bind"] for a in page.all("input") if "data-bind" in a} == {"input." + k for k in default_input}
    page.one("form", method="get", action=base + run_id)
    for workflow, path in ((DEMO, D), (REVIEW, R)):
        page.one("a", href=path + SUFFIX[filters], **{"data-attr:aria-current": f"$selectedWorkflowId === '{workflow}' ? 'page' : 'false'"})
    page.one("svg")
    page.one("p", role="status", **{"data-status": "Completed" if run_id else "Idle"})
    host = page.one("div", id="selected-inspector-host")
    if run_id:
        assert host["data-init"] == f"@get('/events/runs/{run_id}')"
        page.one("section", id=f"run-{run_id}-inspector")
    else:
        assert "data-init" not in host and "/events/runs/" not in html
    region = page.one("section", id="run-history-region")
    assert region["data-init"] == f"@get('/events/history{SUFFIX[filters]}')"
    visible = ["run-history-" + r["id"] for r in reversed(rows)] if filters != "Triple" else []
    assert [a["id"] for a in page.all("tr") if "id" in a] == (visible or ["run-history-empty"])


def request(action, rows):
    p, q = action["params"]["p"], action["params"]["q"]
    ids = [r["id"] for r in rows] + ["not-retained", "not-retained"]
    if action["name"] == "get":
        path = {"Root": "/", "Workflow": f"/workflows/{DEMO}", "ReviewWorkflow": f"/workflows/{REVIEW}", "MissingSlash": D[:-1],
                "Runless": D, "ReviewRunless": R, "First": D + ids[0], "Second": D + ids[1],
                "WrongOwner": R + ids[0], "BadTail": D + "bad/extra", "UnknownWorkflow": "/workflows/absent/runs/",
                "DuplicateFilter": D + "?history_status=running&history_status=failed"}[p]
        return "GET", path + RAW[q], None, {}
    assert action["name"] == "submit"
    raw_filters = {"Full": SIGNALS["Triple"], "Reordered": SIGNALS["Triple"], "Mixed": ("unknown", "Manual", "completed"),
                   "StatusOnly": SIGNALS["Status"], "AllNoise": ("unknown", "Manual", "all")}
    body = {"selectedWorkflowId": "absent" if p == "UnknownActionWorkflow" else DEMO,
            "input": {"label": "  " if p == "Invalid" else f"  launch-{len(rows) + 1}  ", "step_delay_ms": 100}}
    if q != "Bare":
        body.update(zip(KEYS, raw_filters[q]))
    if p == "MissingField":
        del body["input"]
    return ("POST", "/actions/runs", "{" if p == "BrokenJson" else json.dumps(body),
            {"Datastar-Request": "true", "Content-Type": "text/plain" if p == "WrongMedia" else "application/json"})


def response(observed, state, before, after):
    status, headers, body = observed
    op, kind, view, filters = (state[k] for k in ("op", "reply", "view", "filters"))
    expected = {"Redirect": 307, "Document": 200, "Script": 200, "InputFeedback": 200,
                "UnknownFeedback": 200, "BadRequest": 400, "Missing": 404, "QueryFailure": 500}[kind]
    assert status == expected, (kind, status, body[:180])
    assert len(after) == state["runs"] and len(before) == state["before"], (after, state)
    if kind == "Script":
        assert after[:-1] == before and len(after) == len(before) + 1
        row = after[-1]
        assert row["id"] and row["id"] not in [r["id"] for r in before]
        assert row == {"id": row["id"], "workflow": DEMO, "manual": True, "completed": True,
                       "input": {"label": f"launch-{len(after)}", "step_delay_ms": 100}}, row
    else:
        assert before == after
    if kind in ("Script", "Redirect"):
        path = {"DemoIdle": D, "ReviewIdle": R}.get(view)
        if path is None:
            path = D + after[{"One": 0, "Two": 1}[view]]["id"]
        url = path + SUFFIX[filters]
    if kind == "Redirect":
        assert headers["location"] == url, (headers, url)
        return
    assert "location" not in headers
    if kind == "Document":
        assert headers["content-type"].startswith("text/html")
        document(body, view, filters, after)
    elif kind == "Missing":
        page = Page(body)
        page.one("meta", **{"http-equiv": "refresh", "content": "2; url=/"})
        page.one("a", href="/")
        assert "Page not found" in body
    elif kind == "BadRequest":
        assert headers["content-type"].startswith("text/plain")
        diagnostic = {"WrongMedia": "Content-Type: application/json", "BrokenJson": "invalid JSON syntax",
                      "MissingField": "missing field `input`"}[op]
        assert body.startswith("bad request:") and diagnostic in body
    elif kind == "QueryFailure":
        assert body == "internal server error"
    else:
        assert headers["content-type"] == "text/event-stream"
        if kind == "Script":
            assert body == ('event: datastar-patch-elements\ndata: selector body\ndata: mode append\n'
                            'data: elements <script data-effect="el.remove()">window.location.assign('
                            + json.dumps(url) + ')</script>\n\n'), body
        else:
            message = ("unknown workflow: absent" if kind == "UnknownFeedback"
                       else "invalid run input: demo-workflow: label: must not be blank\n")
            assert body == 'event: datastar-patch-signals\ndata: signals ' + json.dumps(
                {"requestMessage": message}, separators=(",", ":")) + '\n\n', body


def rows(process):
    process.stdin.write("settled\n")
    process.stdin.flush()
    return json.loads(process.stdout.readline())


def replay(command, name, trace):
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as p:
        try:
            address = p.stdout.readline().strip()
            assert address.startswith("127.0.0.1:") and not rows(p)
            before = []
            for step in trace[1:]:
                conn = HTTPConnection(address, timeout=10)
                try:
                    conn.request(*request(step["action"], before))
                    reply = conn.getresponse()
                    observed = (reply.status, {k.lower(): v for k, v in reply.getheaders()}, reply.read().decode())
                finally:
                    conn.close()
                after = rows(p)
                try:
                    response(observed, step["state"], before, after)
                except (AssertionError, ValueError, KeyError, IndexError) as e:
                    raise AssertionError((name, step["step"], step["action"]["params"], str(e))) from e
                before = after
        finally:
            p.stdin.close()
            p.wait(timeout=10)
        assert p.returncode == 0


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("assertions must be enabled")
    proof = json.loads(Path(sys.argv[1]).read_text())
    assert proof["spec"] == "LocalNavigation" and proof["result"] == "proved" and proof["closure"]
    traces = proof["reachables"]
    declared = re.findall(r"^  reachable (\w+)", (ROOT / "docs/formal/local-navigation.fsl").read_text(), re.M)
    assert set(traces) == set(declared) and len(declared) == len(traces)
    with native_host() as command:
        for name, case in sorted(traces.items()):
            assert 0 < case["witnessed_at_step"] == len(case["witness"]) - 1
            replay(command, name, case["witness"])
    print(f"Replayed {len(traces)} witnesses and {sum(len(t['witness']) - 1 for t in traces.values())} HTTP requests.")
