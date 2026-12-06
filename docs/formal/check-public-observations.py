"""Compare public HTTP and commit observations to the portable FSL cases. Python 3.9+."""

import argparse
import json
from datetime import datetime
from itertools import product
from pathlib import Path
from uuid import UUID, RFC_4122


def check(condition, detail):
    if not condition:
        raise ValueError(detail)


def equal(actual, expected, field):
    # Do not allow JSON true/false to compare equal to 1/0 in Python.
    def canonical(obj):
        return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False)
    if canonical(actual) != canonical(expected):
        raise ValueError(f"{field}: expected {str(expected)[:400]}, got {str(actual)[:400]}")


def keys(obj, field_names):
    equal(sorted(obj), sorted(field_names.split()), 'JSON members')


def identity(text, kind):
    prefix, suffix = text.split('_', 1)
    ident = UUID(suffix)
    check(prefix == kind and str(ident) == suffix and ident.version == 4 and ident.variant == RFC_4122, text)


def timestamp(text):
    check(text.endswith('Z') and datetime.fromisoformat(text[:-1] + '+00:00').utcoffset().total_seconds() == 0, text)


seed = 'run_00000000-0000-4000-8000-000000000001'
read_calls = ['GET /api/workflows', 'GET /api/runs']
port_calls = {'NoPort': [], 'AssetFetch': ['asset /app.css'], 'StartCommand': ['POST /api/runs'],
              'ResumeCommand': [f'POST /api/runs/{seed}/resume'], 'OverviewReads': read_calls,
              'DetailReads': [*read_calls, f'GET /api/runs/{seed}']}
admissions = ['Admitted', 'Anonymous', 'WrongAudience', 'Unconfigured']
requests = ['Asset', 'BadMedia', 'BadResumeId', 'CrossSite', 'DuplicateVersion', 'IndexHtml',
            'InvalidSelection', 'OriginMissing', 'OriginWrong', 'Overview', 'Selected', 'TooManyBytes',
            'ValidResume', 'ValidStart']


def by(items, fn):
    mapping = {fn(item): item for item in items}
    check(len(mapping) == len(items), 'duplicate observations/cases')
    return mapping


def edge(cases, observations):
    def pair(x):
        return x['who'], x['input']
    expected, actual = by(cases, pair), by(observations, pair)
    pairs = set(product(admissions, requests))
    check(set(expected) == set(actual) == pairs, 'missing/unexpected admission or request')
    for key in sorted(pairs):
        state, got = expected[key], actual[key]
        port = state['port']
        calls = got['calls']
        if port in ('OverviewReads', 'DetailReads'):
            equal(calls[-1:], ['asset /index.html'], (key, 'render after data'))
            calls = calls[:-1]  # The order of independent reads is unspecified.
        equal(sorted(calls), sorted(port_calls[port]), (key, 'calls'))
        redirect = port in ('StartCommand', 'ResumeCommand')
        equal(got['status'], state['status'] or (303 if redirect else 200), (key, 'HTTP'))
        if redirect:
            location = got['location']
            prefix = '/?runId='
            check(location.startswith(prefix), (key, location))
            rid = location[len(prefix):]
            identity(rid, 'run')
            check((rid == seed) == (port == 'ResumeCommand'), (key, rid))
        else:
            equal(got['location'], None, (key, 'unexpected redirect'))


pins = {'DemoV1': ('demo', '1.0.0', 'demo-1_0_0-graph-1'),
        'DemoV2': ('demo', '2.0.0', 'demo-2_0_0-graph-1'),
        'Development': ('jcode-development', '1.0.0', 'jcode-development-1_0_0-graph-1')}
phases = {'Prepare': ('running', 'prepare'), 'Approval': ('waiting', 'approval'),
          'Publish': ('running', 'publish'), 'Released': ('completed', 'completed'),
          'ImplementIntent': ('running', 'implement.intent'), 'ImplementWait': ('waiting', 'implement.awaiting'),
          'ImplementAccepted': ('running', 'implement.accepted'), 'VerifyIntent': ('running', 'verify.intent'),
          'VerifyWait': ('waiting', 'verify.awaiting'), 'Completing': ('running', 'verify.completing'),
          'Verified': ('completed', 'completed'), 'Failed': ('failed', 'failed')}
batches = {'Pending': '', 'Prepare': 'run.started node.started:prepare',
           'Approval': 'node.succeeded:prepare node.started:approval run.waiting:approval',
           'Publish': 'run.resumed node.succeeded:approval node.started:publish',
           'Released': 'node.succeeded:publish run.completed', 'ImplementIntent': 'run.started node.started:implement',
           'ImplementWait': 'run.waiting:implement', 'ImplementAccepted': 'run.resumed node.succeeded:implement',
           'VerifyIntent': 'node.started:verify', 'VerifyWait': 'run.waiting:verify', 'Completing': 'run.resumed',
           'Verified': 'node.succeeded:verify run.completed'}
visual = {'node.started': 'running', 'node.succeeded': 'succeeded', 'node.failed': 'failed', 'run.waiting': 'waiting'}


def event_payload(tag, pin):
    draft = 'draft:v1' if pin == 'DemoV1' else 'draft:v2:reviewed'
    if tag.startswith('node.failed:'):
        return {'message': 'A submitted turn is missing. It will not be resubmitted automatically.'}
    return {'node.succeeded:prepare': {'output': draft}, 'node.succeeded:approval': {'approved': True},
            'node.succeeded:publish': {'output': 'published:' + draft},
            'node.succeeded:implement': {'output': 'implement result'},
            'node.succeeded:verify': {'output': 'verify result'}}.get(tag, {})


def events_model(state, events, previous):
    phase = state['phase']
    prior = previous['events'] if previous else []
    equal(events[:len(prior)], prior, 'append-only prefix')
    tags, node_states, execution, seen = [], {}, {}, set()
    for index, event in enumerate(events, 1):
        kind, node = event['type'], event.get('nodeId')
        keys(event, 'eventId payload createdAt type runId sequence' + (' nodeId executionId attempt' if kind in visual else ''))
        identity(event['eventId'], 'event')
        timestamp(event['createdAt'])
        check(event['eventId'] not in seen, 'reused eventId')
        seen.add(event['eventId'])
        equal(event['sequence'], index, 'event sequence')
        if kind in visual:
            identity(event['executionId'], 'execution')
            equal(event['attempt'], 1, 'attempt')
            equal(execution.setdefault(node, event['executionId']), event['executionId'], 'execution ID within node')
            node_states[node] = visual[kind]
        tag = kind if node is None else f'{kind}:{node}'
        tags.append(tag)
        equal(event['payload'], event_payload(tag, state['pin']), f'{tag} payload')
    check(len(set(execution.values())) == len(execution), 'sharing executionId across nodes')
    if phase == 'Failed':
        # The sampled failure stimulus is a missing acknowledged receipt in a waiting node.
        node = prior[-1]['nodeId']
        batch = f'run.resumed node.failed:{node} run.failed'
    else:
        batch = batches[phase]
    equal(tags[len(prior):], batch.split(), 'event batch')
    return tags, node_states


def graph_model(pin, gid, tags, states):
    if pin == 'Development':
        nodes = [('implement', 'Implement task', 'task'), ('verify', 'Verify and fix', 'task')]
        edges = [('implement', 'verify', 'implementation complete')]
    else:
        first, last = ('Prepare release', 'Publish release') if pin == 'DemoV1' else ('Enrich release', 'Publish enriched release')
        nodes = [('prepare', first, 'task'), ('approval', 'Manual approval', 'checkpoint'), ('publish', last, 'task')]
        edges = [('prepare', 'approval', 'done'), ('approval', 'publish', 'Resume')]
    graph_nodes = [dict(nodeId=n, label=label, kind=kind) for n, label, kind in nodes]
    graph_edges = [dict(source=s, target=t, label=label, edgeId=s+'-'+t) for s, t, label in edges]
    shape_nodes = [dict(**n, id=n['nodeId'], type='node', state=states.get(n['nodeId'], 'idle'),
                        position=dict(x=48+280*i, y=72), size=dict(width=224, height=100)) for i, n in enumerate(graph_nodes)]
    shape_edges = [dict(source=s, target=t, label=label, id=s+'-'+t, type='edge',
                        traversed=f'node.succeeded:{s}' in tags and f'node.started:{t}' in tags) for s, t, label in edges]
    return (dict(graphId=gid, schemaVersion=1, nodes=graph_nodes, edges=graph_edges), dict(nodes=shape_nodes, edges=shape_edges))


def detail(state, data, previous):
    keys(data, 'run state events graph shapes')
    run, events = data['run'], data['events']
    keys(run, 'runId workflowId workflowVersion graphId status revision snapshot createdAt updatedAt')
    pin, phase = state['pin'], state['phase']
    workflow, version, gid = pins[pin]
    equal([run['workflowId'],run['workflowVersion'],run['graphId']], [workflow,version,gid], 'pinned identity')
    identity(run['runId'], 'run')
    for prop in ('createdAt', 'updatedAt'):
        timestamp(run[prop])
    if previous:
        for prop in ('runId', 'createdAt'):
            equal(run[prop], previous['run'][prop], f'immutable {prop}')
    equal(run['revision'], state['revision'], 'durable revision')
    equal(len(events), state['sequence'], 'event count')
    for e in events:
        equal(e['runId'], run['runId'], 'event owner')
    equal(data['state'], {k:run[k] for k in ('runId','revision','snapshot')}, 'canonical state')
    status, path = phases[phase] if phase != 'Pending' else ('pending','implement.allocate' if pin == 'Development' else 'Ready')
    snapshot = run['snapshot']
    keys(snapshot, 'schemaVersion version machine')
    keys(snapshot['machine'], 'version _tag active' + (' completed' if status == 'completed' else ''))
    if status == 'completed':
        equal(snapshot['machine']['completed'], [{'path': ''}, {'path': 'completed'}], 'completed paths')
    equal([run['status'],snapshot['schemaVersion'],snapshot['version'],snapshot['machine']['_tag'],snapshot['machine']['version'],
           snapshot['machine']['active'][-1]['path']], [status,1,version,'MachineSnapshot',2,path], 'snapshot checkpoint')
    tags, states = events_model(state, events, previous)
    graph, shapes = graph_model(pin, gid, tags, states)
    equal(data['graph'], graph, 'immutable graph')
    equal(data['shapes'], shapes, 'graph projection')

catalog = {'workflows': [
    {'inputs': [], 'name':'Release checkpoint', 'versions':['1.0.0','2.0.0'], 'workflowId':'demo'},
    {'inputs': [dict(kind='text', label='Public GitHub repository', maxLength=256, name='repository',
                     placeholder='https://github.com/owner/repository', required=True),
                dict(kind='textarea', label='Development task', maxLength=16000, name='task',
                     placeholder='Describe the change to implement and verify.', required=True)],
     'name':'Pi development','versions':['1.0.0'],'workflowId':'jcode-development'}]}
errors = {'MissingRun': (404,'NotFound'), 'TerminalConflict': (409,'InvalidOperation'), 'ServiceLost':(502,'ExternalError'),
          'StorageError':(500,'ExternalError'), 'InvalidRequest':(400,'InvalidRequest'),
          'Forbidden':(403,'Forbidden'), 'UnknownWorkflow':(409,'InvalidOperation')}


def body(record, status):
    equal(record['status'], status, 'HTTP status')
    check(isinstance(record['body'], str), 'expected native response text')
    return json.loads(record['body'])


def error(record, reply):
    status, name = errors[reply]
    data = body(record, status)
    keys(data, 'error message')
    equal(data['error'], name, 'error category')
    check(isinstance(data['message'], str) and data['message'], 'empty error message')


def scenarios(expected, observed):
    actual = by(observed, lambda x:x['name'])
    check(set(expected) == set(actual) == {'DemoV1','DemoV2','lost-dispatch','pi-success',
          'pi-missing-implementation','pi-missing-verification'}, 'missing/unexpected scenario')
    commands = writes = 0
    for name, steps in expected.items():
        check(len(steps) > 0, (name, 'empty scenario'))
        observed_steps = actual[name]['steps']
        equal(len(observed_steps), len(steps), (name, 'HTTP request count'))
        previous, submissions = None, 0
        for expected_step, step in zip(steps, observed_steps):
            op, state = expected_step['op'], expected_step['after']
            try:
                equal(step['op'], op, 'request')
                commands += 1
                equal(len(step['writes']), len(expected_step['writes']), 'commit count')
                for want, got in zip(expected_step['writes'], step['writes']):
                    writes += 1
                    committed = body(got, 200)
                    detail(want, committed, previous)
                    previous = committed
                check((state['phase'] == 'Absent') == (previous is None), 'missing/unexpected run')
                calls = []
                if previous is not None:
                    rid, workflow = previous['run']['runId'], previous['run']['workflowId']
                    calls = [f'saved {rid}'] * len(step['writes'])
                    if op in ('Development','DemoV1','DemoV2','LoseStart'):
                        calls.insert(1, f'start {workflow} {rid}')
                    if op in ('Resume','Poll','ForgetReceipt','FinishImplementation','FinishVerification'):
                        calls.insert(0, f'resume {workflow} {rid}')
                equal(step['trace'], calls, 'commit/dispatch order and binding identity')
                if previous is None:
                    error(step['readback'], 'MissingRun')
                else:
                    equal(body(step['readback'], 200), previous, 'independent read after request')
                    equal(previous['run']['revision'], state['revision'], 'final revision')
                listed = {'runs': [previous['run']] if previous else []}
                equal(body(step['list'], 200), listed, 'independent list')
                reply = state['reply']
                if reply in errors:
                    error(step['response'], reply)
                elif reply == 'CatalogBody':
                    equal(body(step['response'], 200), catalog, 'catalog')
                elif reply in ('EmptyList', 'RunList'):
                    equal(body(step['response'], 200), listed, 'caller list')
                else:
                    check(reply in ('DetailBody','CreatedBody'), f'unmapped FSL reply {reply}')
                    equal(body(step['response'], 201 if reply == 'CreatedBody' else 200), previous, 'command/detail response')
                # The controlled Pi port counts actual new submissions, not polls or repeated observations.
                submissions += int(op in ('Development', 'FinishImplementation'))
                equal(step['submissions'], submissions, 'Pi submissions')
            except (ValueError, KeyError, TypeError, IndexError) as exc:
                raise ValueError(f'{name}:{op}: {exc}') from exc
    return commands, writes


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cases', type=Path)
    parser.add_argument('observations', type=Path)
    args = parser.parse_args()
    cases, observations = [json.loads(p.read_text()) for p in (args.cases, args.observations)]
    edge(cases['admissions'], observations['admissions'])
    commands, writes = scenarios(cases['scenarios'], observations['scenarios'])
    print(f"Matched {len(cases['admissions'])} admission cases, {len(cases['scenarios'])} run scenarios, "
          f"{commands} Control requests and {writes} durable checkpoints.")
