#!/usr/bin/env python3
"""Create a pose-labeled xctestrun for the separate UI runner; never run it."""
import argparse
from pathlib import Path
import plistlib
import re

parser = argparse.ArgumentParser()
parser.add_argument('input', type=Path)
parser.add_argument('output', type=Path)
parser.add_argument('--pose', required=True, choices=['default-unverified', 'closed', 'partially-open-book', 'partially-open-tabletop', 'open', 'not-applicable-standard-device'])
parser.add_argument('--source', required=True)
parser.add_argument('--phase', choices=['form', 'offline-chat'], default='form')
parser.add_argument('--target', choices=['duo', 'duo-27-1', 'phone', 'ipad'], default='duo')
args = parser.parse_args()
if (args.target in ['duo', 'duo-27-1']) == (args.pose == 'not-applicable-standard-device'):
    parser.error('phone/ipad require not-applicable-standard-device; duo requires a Duo pose label')
if not re.fullmatch(r'[0-9a-f]{40}', args.source):
    parser.error('--source must be the verified full app source commit')
if args.output.exists():
    parser.error('refusing to overwrite a previous pose run configuration')
if args.output.parent.resolve() != args.input.parent.resolve():
    parser.error('pose copy must stay beside the input so __TESTROOT__ paths resolve')
data = plistlib.loads(args.input.read_bytes())
method = {
    'form': 'testUnsavedServerFormKeyboardRotationsAndDismissal',
    'offline-chat': 'testOfflineChatSidebarDraftAndResizing',
}[args.phase]
count = 0
def configure(value):
    global count
    if isinstance(value, dict):
        if 'TestBundlePath' in value and 'DuoInstalledAppTests' in value['TestBundlePath']:
            environment = value.setdefault('EnvironmentVariables', {})
            environment.update(DUO_QA_DISPOSABLE='1', DUO_QA_POSE=args.pose, DUO_QA_SOURCE=args.source,
                               DUO_QA_PHASE=args.phase, DUO_QA_DEVICE_TARGET=args.target)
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
args.output.write_bytes(plistlib.dumps(data))
print(args.output)
