"""Synthetic harness API v1 peer. Only a private Unix socket and two test fixture files."""

import json
import os
from pathlib import Path
import socket
import sys


def serve():
    root = Path.cwd()
    assert (root / '.translation-fixture').is_file()
    fixture = Path(os.environ['FLOWDECK_FIXTURE']).resolve()
    assert fixture.parent == root / 'fixtures'
    src, dst = fixture / 'source.md', fixture / 'nested/translated.md'
    log = fixture / 'wire.jsonl'
    session = 0

    def record(**fields):
        with log.open('a') as f:
            f.write(json.dumps(fields) + '\n')

    env = {k: v for k, v in os.environ.items() if k.startswith('JCODE_OPENROUTER_')}
    record(op='launch', workingDirectory=str(root), settings=env,
           loginMarkerAbsent=not os.path.lexists(Path(os.environ['JCODE_HOME']) / 'auth.json'),
           syntheticKey=os.environ.get('OPENCODE_GO_API_KEY') == 'test-only',
           noCustomProfile=not any(k in os.environ for k in ['JCODE_PROVIDER_PROFILE_ACTIVE', 'JCODE_PROVIDER_PROFILE_NAME']))
    assert sys.argv[1:3] == ['api-bridge', '--api-socket'] and len(sys.argv) == 4
    endpoint = Path(sys.argv[3]); assert endpoint.parent.parent.parent == Path(os.environ['TMPDIR'])
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        server.bind(str(endpoint)); server.listen(2)
        server.settimeout(18)  # Bound the fixture lifetime even if the observing process exits abnormally.
        while True:
            connection, _ = server.accept()
            connection.settimeout(18)
            with connection, connection.makefile('rb') as reader:
                for line in reader:
                    frame = json.loads(line); op = frame.pop('req'); request_id = frame.pop('id')
                    assert frame.pop('v') == 1
                    record(op=op, fields=frame, parent=dst.parent.is_dir())

                    def emit(event, reply=True, **data):
                        envelope = {'v': 1, 'ev': event, **data}
                        if reply:
                            envelope['reply_to'] = request_id
                        connection.sendall((json.dumps(envelope) + '\n').encode())

                    if op == 'hello':
                        emit('hello_ok', version=1, server='fixture/1')
                    elif op == 'create_session':
                        session += 1
                        emit('attached', session={'session_id': f'fixture-{session}', 'status': 'idle', 'working_dir': frame['working_dir']})
                    elif op == 'set_model':
                        emit('ok')
                    elif op in ('read_file', 'file_status'):
                        path = (root / frame['path']).resolve(); assert path in (src, dst)
                        fields = {'session_id': frame['session_id'], 'path': frame['path']}
                        if op == 'file_status':
                            emit('file_status', **fields, exists=path.exists(), kind='file' if path.is_file() else 'directory' if path.is_dir() else 'missing')
                        elif not path.is_file():
                            emit('error', code='invalid_request', message='fixture source unavailable')
                        else:
                            data = path.read_bytes(); n = frame['max_bytes']
                            emit('file_content', **fields, size=len(data), truncated=len(data) > n, content=data[:n].decode())
                    elif op == 'send_message':
                        case = fixture.name
                        if case == 'FolderTarget':
                            dst.mkdir()
                        elif case not in ('NoTarget', 'Existing'):
                            dst.write_bytes({'ExactLimit': b'z' * 1048576, 'LongTarget': b'z' * 1048577, 'EmptyTarget': b' \t\n'}.get(case, b'# Fake translation\n'))
                        sid = {'session_id': frame['session_id']}
                        for event, fields in [('message_accepted', {}), ('reasoning_delta', {'text': 'fixture reasoning'}),
                                ('tool_start', {'call_id':'t1', 'name':'fixture'}),
                                ('tool_done', {'call_id':'t1','name':'fixture','output':'synthetic','error':None}),
                                ('text_delta', {'text':' \t' if case == 'BlankReply' else 'fixture reply'}),
                                ('token_usage', {'input':9,'output':3,'cache_read_input':2}), ('turn_done', {})]:
                            emit(event, reply=False, **sid, **fields)
                    else:
                        raise ValueError('unexpected fixture request: ' + op)


if __name__ == '__main__':
    serve()
