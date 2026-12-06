"""Replay FSL witnesses through an isolated build, real Rust WorkflowService and SDK, synthetic Unix bridge."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
SCRATCH = ROOT / 'tmp/local-translation'
NODE, LIMIT = 'translate_files', 1048576
CASES = set('Written BlankReply Existing ExactLimit BadPath BadTarget LongTargetPath BlankLanguage LongLanguage ExtraField NoConfig TemplateKey EmptySource LongSource MissingSource NoTarget FolderTarget EmptyTarget LongTarget'.split())
PROFILE = {'API_BASE':'https://synthetic.invalid/v1','API_KEY_NAME':'OPENCODE_GO_API_KEY','ENV_FILE':'opencode-go.env',
           'CACHE_NAMESPACE':'opencode-go','PROVIDER_FEATURES':'0','TRANSPORT_STATE':'direct-api-key','STATIC_MODELS':'fixture-model','MODEL':'fixture-model'}


def inputs(case):
    src = f'fixtures/{case}/source.md'; dst = f'fixtures/{case}/nested/translated.md'
    normalized = {'source_path':src, 'target_path':dst, 'target_language':'Japanese'}
    raw = {'source_path':'\u3000' + src + ' ', 'target_path':' ' + dst + '\t', 'target_language':' Japanese '}
    if case == 'BadPath': raw['source_path'] = '../never-read.md'
    if case == 'BadTarget': raw['target_path'] = 'fixtures/BadTarget/../BadTarget/nested/translated.md'
    if case == 'LongTargetPath': raw['target_path'] = '界' * 161
    if case == 'BlankLanguage': raw['target_language'] = ' \u3000\t'
    if case == 'LongLanguage': raw['target_language'] = '界' * 41
    if case == 'ExtraField': raw['extra'] = True
    return raw, normalized


def signature(path):
    return ('file:' + hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file()
            else 'directory' if path.is_dir() else 'missing')


def run_case(stage, binary, case, sockets):
    fixture = stage / 'fixtures' / case; fixture.mkdir(parents=True)
    config = fixture / 'home/config/glossshift'; config.mkdir(parents=True)
    if case != 'NoConfig':
        (config / 'config.toml').write_text('active_provider="selected"\n[providers.decoy]\nmodel="unused"\nbase_url="https://unused.invalid"\ncredential="unused"\n[providers.selected]\nbase_url="https://synthetic.invalid/v1"\nmodel="fixture-model"\ncredential="chosen"\n')
        key = 'replace-me' if case == 'TemplateKey' else 'test-only'
        (config / 'credentials.toml').write_text(f'[credentials.chosen]\napi_key=" {key} "\n[credentials.unused]\napi_key="unused"\n')
    raw, norm = inputs(case); src, dst = (stage / norm[k] for k in ('source_path','target_path'))
    if case != 'MissingSource':
        src.write_bytes({'EmptySource':b' \n\t', 'LongSource':b'a' * (LIMIT+1), 'ExactLimit':b'a' * LIMIT}.get(case, b'# Source\n'))
    if case == 'Existing': dst.parent.mkdir(); dst.write_bytes(b'previous output\n')
    before = signature(src)
    synthetic_login_home = fixture / 'home/.jcode'; synthetic_login_home.mkdir()
    (synthetic_login_home / 'auth.json').write_text('{"fixture":true}')
    env = {'PATH':'/usr/bin:/bin','HOME':str(fixture / 'home'),'XDG_CONFIG_HOME':str(config.parent),
           'TMPDIR':str(sockets),'JCODE_BIN':str(stage / 'fake-translation-cli'),'FLOWDECK_FIXTURE':str(fixture)}
    proc = subprocess.run([binary], input=json.dumps([raw] * (2 if case == 'Written' else 1)), cwd=fixture, env=env,
                          check=True, capture_output=True, text=True, timeout=25)
    wire = fixture / 'wire.jsonl'; entries = [json.loads(line) for line in wire.read_text().splitlines()] if wire.exists() else []
    # Replace only absolute equal-to-workspace fields. A wrong working directory survives comparison.
    for entry in entries:
        if entry.get('workingDirectory') == str(stage): entry['workingDirectory'] = '$WORKSPACE'
        if entry.get('fields', {}).get('working_dir') == str(stage): entry['fields']['working_dir'] = '$WORKSPACE'
    return {'runs':json.loads(proc.stdout), 'wire':entries, 'sourceUnchanged':before == signature(src),
            'target':signature(dst), 'parent':dst.parent.is_dir()}


def collect(samples):
    SCRATCH.mkdir(parents=True, exist_ok=True)
    target = Path(os.environ.get('CARGO_TARGET_DIR', ROOT / 'target')).resolve(); target.mkdir(parents=True, exist_ok=True)
    # A short private socket directory avoids AF_UNIX's platform path limit. All file data lives in the disposable copy.
    with tempfile.TemporaryDirectory(dir=SCRATCH) as temp, tempfile.TemporaryDirectory(prefix='fd', dir='/tmp') as sockets:
        stage = Path(temp); (stage / '.translation-fixture').touch()
        for name in ['src', 'crates']:
            shutil.copytree(ROOT / name, stage / name)
        for name in ['Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml']:
            shutil.copy2(ROOT / name, stage / name)
        (stage / 'examples').mkdir(); shutil.copy2(ROOT/'examples/local_translation_observer.rs', stage/'examples')
        cli = stage / 'fake-translation-cli'
        cli.write_text(f'#!{sys.executable}\n' + (ROOT / 'tests/fixtures/local_translation_cli.py').read_text()); cli.chmod(0o700)
        binary = stage / 'observer'
        with (target / 'local-translation-build.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            subprocess.run(['cargo','build','--offline','--locked','--example','local_translation_observer'], cwd=stage,
                           env={**os.environ, 'CARGO_TARGET_DIR':str(target)}, check=True)
            shutil.copy2(target / 'debug/examples/local_translation_observer', binary)
        return {case: run_case(stage, binary, case, Path(sockets)) for case in samples}


REJECT = {'BadPath':'source_path: must be a safe relative file path', 'BadTarget':'target_path: must be a safe relative file path',
          'LongTargetPath':'target_path: length is greater than 160', 'BlankLanguage':'target_language: must not be blank',
          'LongLanguage':'target_language: length is greater than 40', 'ExtraField':'unknown field `extra`'}
FAILURES = {'Source':'before_run` failed: translation source is empty or exceeds the node file limit',
            'Contents':'after_run` failed: the generated translation is empty or exceeds the node file limit',
            'Status':'after_run` failed: jcode did not create the requested translation file'}
SPECIAL = {'MissingSource':'invalid_request: fixture source unavailable', 'NoConfig':'failed to read GlossShift config.toml:',
           'TemplateKey':'GlossShift credential is empty or still uses the template value'}


def expected_target(case):
    if case == 'FolderTarget': return 'directory'
    contents = {'Written':b'# Fake translation\n', 'BlankReply':b'# Fake translation\n', 'Existing':b'previous output\n',
                'ExactLimit':b'z'*LIMIT, 'EmptyTarget':b' \t\n', 'LongTarget':b'z'*(LIMIT+1)}.get(case)
    return 'missing' if contents is None else 'file:' + hashlib.sha256(contents).hexdigest()


def compare(trace, observation):
    state = trace[-1]['state']; case = state['sample']; _, norm = inputs(case)
    src, dst = norm['source_path'], norm['target_path']
    runs, wire = observation['runs'], observation['wire']
    assert observation['target'] == expected_target(case) and observation['sourceUnchanged']
    assert observation['parent'] == state['parent'] and len(runs) == (2 if case == 'Written' else 1)
    if state['stage'] == 'Rejected':
        assert not wire and runs[0]['rows'] == 0 and runs[0]['quiet'] and REJECT[case] in runs[0]['invalid']
        return
    actions = [s['action']['name'] for s in trace[1:]]
    ids = set(); expected_ops = []
    entered = ['source' in actions, 'turn' in actions, 'status' in actions, 'contents' in actions]
    prompt = f"Translate {src} into Japanese and write the complete translation to {dst}. Use jcode's file tools to read and write files. Preserve Markdown structure, do not modify any other file, and finish only after checking the output file."
    if entered[0]:
        expected_ops.extend(['launch','hello'])
        launch = wire[0]; assert launch['workingDirectory'] == '$WORKSPACE' and launch['syntheticKey'] and launch['noCustomProfile'] and launch['loginMarkerAbsent']
        assert launch['settings'] == {'JCODE_OPENROUTER_' + k:v for k,v in PROFILE.items()}
        assert wire[1]['fields']['min_version'] == wire[1]['fields']['max_version'] == 1
    for i, run in enumerate(runs, 1):
        sid = f'fixture-{i}'
        if entered[0]:
            start = len(expected_ops)
            expected = [('create_session',{'working_dir':'$WORKSPACE'}), ('set_model',{'session_id':sid,'model':'fixture-model'}),
                        ('read_file',{'session_id':sid,'path':src,'max_bytes':LIMIT})]
            if entered[1]: expected.append(('send_message',{'session_id':sid, 'content':prompt}))
            if entered[2]: expected.append(('file_status',{'session_id':sid,'path':dst}))
            if entered[3]: expected.append(('read_file',{'session_id':sid,'path':dst,'max_bytes':LIMIT}))
            segment = wire[start:start+len(expected)]
            assert [(e['op'],e['fields']) for e in segment] == expected, (case, segment, expected)
            assert all(e['parent'] for e in segment[2:])
            expected_ops.extend(op for op,_ in expected)
        assert run['accepted'] and run['manual'] and run['workflow'] == 'jcode-translation' and run['rows'] == i
        identifier = uuid.UUID(run['id']); assert identifier.version == 4 and identifier not in ids; ids.add(identifier)
        assert run['input'] == norm and run['summary'] == f'{src} -> {dst} · Japanese'
        assert not run['edges'] and len(run['steps']) == 1
        step = run['steps'][0]; assert step['node'] == NODE and step['edge'] is None
        events = [['start'], ['enter',NODE,1]]
        if state['stage'] == 'Completed':
            text = f'Translation written to {dst}' if state['text'] == 'PathFallback' else 'fixture reply'
            output = {'session_id':sid,'text':text,'reasoning':'fixture reasoning','tool_calls':[
                {'call_id':'t1','name':'fixture','output':'synthetic','error':None}], 'usage':{'input':9,'output':3,'cache_read_input':2}}
            assert step['payload'] == {'input':norm, 'translation_output_path':dst, 'jcode_output':output}
            assert not run['failure'] and run['nodes'] == [NODE] and step['output'] == text and step['status'] == ['completed']
            assert run['events'] == events + [['leave',NODE,1,None],['complete']]
        else:
            message = run['failure']
            if case in SPECIAL:
                assert state['failure'] == ('Source' if case == 'MissingSource' else 'Profile')
            diag = SPECIAL[case] if case in SPECIAL else FAILURES[state['failure']]
            assert diag in message and not run['nodes'] and step['payload'] == {'input':norm}
            assert step['output'] == message and step['status'] == ['failed',message] and run['events'] == events + [['failed',message]]
    assert [item['op'] for item in wire] == expected_ops


def main():
    if not __debug__: raise SystemExit('Assertion checking must be enabled')
    parser = argparse.ArgumentParser(__doc__); parser.add_argument('proof', type=Path)
    mode = parser.add_mutually_exclusive_group(); mode.add_argument('--write',type=Path); mode.add_argument('--read',type=Path)
    args = parser.parse_args(); proof = json.loads(args.proof.read_text())
    assert proof['spec'] == 'LocalTranslation' and proof['result'] == 'proved' and proof['closure'] and not proof['warnings']
    traces = {w['witness'][-1]['state']['sample']:w['witness'] for w in proof['reachables'].values()}
    assert set(traces) == CASES and len(proof['reachables']) == len(CASES)
    observations = json.loads(args.read.read_text()) if args.read else collect(sorted(traces))
    assert set(observations) == set(traces)
    for case, trace in traces.items():
        try: compare(trace, observations[case])
        except (AssertionError, KeyError, IndexError, TypeError) as error: raise AssertionError(case) from error
    if args.write: args.write.write_text(json.dumps(observations, indent=2)+'\n')
    print(f'Matched {len(traces)} compiler witnesses and {sum(len(o["runs"]) for o in observations.values())} service outcomes.')


if __name__ == '__main__': main()
