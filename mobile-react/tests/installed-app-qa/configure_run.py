#!/usr/bin/env python3
"""Create a pose-labeled xctestrun for the separate UI runner; never run it."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import stat
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument('input', type=Path)
parser.add_argument('output', type=Path)
parser.add_argument('--pose', required=True, choices=['default-unverified', 'closed', 'partially-open-book', 'partially-open-tabletop', 'open', 'not-applicable-standard-device'])
parser.add_argument('--source', required=True)
parser.add_argument('--phase', choices=['form', 'offline-chat', 'real-server', 'pose-prepare', 'pose-verify'], default='form')
parser.add_argument('--target', choices=['duo', 'duo-27-1', 'phone', 'ipad'], default='duo')
parser.add_argument('--trace-keyboard', action='store_true')
parser.add_argument('--fixture-receipt', type=Path)
parser.add_argument('--fixture-token-file', type=Path)
args = parser.parse_args()
if args.trace_keyboard and (args.phase != 'offline-chat' or args.target != 'phone'):
    parser.error('keyboard tracing requires the offline phone test')
if (args.target in ['duo', 'duo-27-1']) == (args.pose == 'not-applicable-standard-device'):
    parser.error('phone/ipad require not-applicable-standard-device; duo requires a Duo pose label')
if args.phase in ['pose-prepare', 'pose-verify'] and args.target not in ['duo', 'duo-27-1']:
    parser.error('posture actions require an owned iPhone Duo')
if args.phase == 'pose-verify' and args.pose == 'default-unverified':
    parser.error('pose-verify requires a posture supplied by the host')
if not re.fullmatch(r'[0-9a-f]{40}', args.source):
    parser.error('--source must be the verified full app source commit')
if args.output.exists():
    parser.error('refusing to overwrite a previous pose run configuration')
server_environment = {}
if args.phase == 'real-server':
    if not args.fixture_receipt or not args.fixture_token_file:
        parser.error('real-server requires a private fixture receipt and token file')
    try:
        receipt = json.loads(args.fixture_receipt.read_text())
        private = Path(os.environ['RUNNER_TEMP']).resolve() / 'agentsdock-real-setup' / args.target / 'private'
        assert private.resolve() == private
        assert args.fixture_receipt.resolve() == private / 'fixture-receipt.json'
        receipt_stat = args.fixture_receipt.lstat()
        assert stat.S_ISREG(receipt_stat.st_mode) and stat.S_IMODE(receipt_stat.st_mode) == 0o600
        assert receipt_stat.st_uid == os.getuid()
        expected = {'schemaVersion': 1, 'ready': True, 'source': args.source, 'target': args.target,
                    'runID': os.environ['GITHUB_RUN_ID'], 'runAttempt': os.environ['GITHUB_RUN_ATTEMPT'],
                    'infrastructureSource': os.environ['SOURCE_SHA']}
        assert re.fullmatch(r'[0-9a-f]{40}', expected['infrastructureSource'])
        assert expected['infrastructureSource'] == os.environ['GITHUB_SHA']
        assert all(receipt.get(key) == value for key, value in expected.items())
        assert re.fullmatch(r'[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}', receipt['udid'])
        assert Path(receipt['privateDirectory']).resolve() == private
        assert args.output.parent.resolve() == private
        assert stat.S_IMODE(private.stat().st_mode) & 0o077 == 0
        assert private.stat().st_uid == os.getuid()
        token_file = args.fixture_token_file.resolve()
        assert token_file == Path(receipt['tokenFile']).resolve() and token_file.parent == private
        token_stat = args.fixture_token_file.lstat()
        assert stat.S_ISREG(token_stat.st_mode) and stat.S_IMODE(token_stat.st_mode) == 0o600
        assert token_stat.st_uid == os.getuid() and token_stat.st_size <= 1024
        token = token_file.read_text().strip()
        assert 16 <= len(token) <= 512 and re.fullmatch(r'[A-Za-z0-9_-]+', token)
        url = urlsplit(receipt['url'])
        assert url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port and 0 < url.port < 65536
        assert not url.username and not url.password and url.path in ['', '/'] and not url.query and not url.fragment
        identity = receipt['serverIdentity']
        assert isinstance(identity, str) and 0 < len(identity) <= 256 and not re.search(r'[\x00-\x1f\x7f]', identity)
        server_environment = {'DUO_QA_SERVER_URL': receipt['url'], 'DUO_QA_SERVER_IDENTITY': identity,
                              'DUO_QA_ACCESS_TOKEN': token}
    except (AssertionError, KeyError, OSError, ValueError, TypeError):
        # Never interpolate fixture values: this error can be included in an
        # external command receipt even though native results remain private.
        parser.error('invalid private real-server fixture provenance or file permissions')
elif args.fixture_receipt or args.fixture_token_file:
    parser.error('fixture credentials are allowed only in the real-server phase')
elif args.output.parent.resolve() != args.input.parent.resolve():
    parser.error('pose copy must stay beside the input so __TESTROOT__ paths resolve')
data = plistlib.loads(args.input.read_bytes())
method = {
    'form': 'testUnsavedServerFormKeyboardRotationsAndDismissal',
    'offline-chat': 'testOfflineChatSidebarDraftAndResizing',
    'pose-prepare': 'testPrepareRetainedDraftForPosture',
    'pose-verify': 'testVerifyRetainedDraftAfterPosture',
    'real-server': 'testRealServerAddAuthenticationRetryAndPersistence',
}[args.phase]
count = 0
def configure(value):
    global count
    if isinstance(value, dict):
        if 'TestBundlePath' in value and 'DuoInstalledAppTests' in value['TestBundlePath']:
            environment = value.setdefault('EnvironmentVariables', {})
            for key in ['DUO_QA_SERVER_URL', 'DUO_QA_SERVER_IDENTITY', 'DUO_QA_ACCESS_TOKEN']:
                environment.pop(key, None)
            environment.update(DUO_QA_DISPOSABLE='1', DUO_QA_POSE=args.pose, DUO_QA_SOURCE=args.source,
                               DUO_QA_PHASE=args.phase, DUO_QA_DEVICE_TARGET=args.target)
            environment.update(server_environment)
            if args.trace_keyboard:
                environment['DUO_QA_TRACE_ROTATION'] = '1'
            value['ParallelizationEnabled'] = False
            value['OnlyTestIdentifiers'] = [f'DuoInstalledAppTests/{method}']
            # A generated or copied skip list must not turn this exact phase
            # into a successful zero-test execution.
            value.pop('SkipTestIdentifiers', None)
            count += 1
        for nested in value.values():
            configure(nested)
    elif isinstance(value, list):
        for nested in value:
            configure(nested)
configure(data)
if count != 1:
    parser.error(f'expected exactly one owned test target, found {count}')
if args.phase == 'real-server':
    def relocate(value):
        if isinstance(value, str):
            return value.replace('__TESTROOT__', str(args.input.parent.resolve()))
        if isinstance(value, dict):
            return {key: item if key in server_environment else relocate(item) for key, item in value.items()}
        if isinstance(value, list):
            return [relocate(item) for item in value]
        return value
    # Auth-bearing configuration stays outside runner/evidence artifact trees.
    # Absolute TESTROOT preserves the original installed runner product paths.
    data = relocate(data)
    descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'wb') as stream:
        stream.write(plistlib.dumps(data))
else:
    args.output.write_bytes(plistlib.dumps(data))
print(args.output)
