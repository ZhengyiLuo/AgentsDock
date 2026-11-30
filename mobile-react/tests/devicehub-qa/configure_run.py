#!/usr/bin/env python3
"""Configure discovery only after checking live ephemeral hosted ownership."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time
import traceback


ACTIONS = {"observe", "open", "partial", "rotate-left", "rotate-right", "closed"}


def verified_environment(owned, inventory, environment, devicehub, action="observe", pid=None):
    assert environment['GITHUB_ACTIONS'] == 'true'
    assert environment['RUNNER_ENVIRONMENT'] == 'github-hosted'
    assert environment['RUNNER_OS'] == 'macOS' and environment['RUNNER_ARCH'] == 'ARM64'
    assert environment['GITHUB_REPOSITORY'] == 'ZhengyiLuo/AgentsDock'
    assert environment['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
    assert environment['ARTIFACT_SUITE'] in {'devicehub-discovery', 'duo-postures'}
    source = environment['SOURCE_SHA']
    assert re.fullmatch(r'[0-9a-f]{40}', source) and source == environment['GITHUB_SHA']
    assert owned['schemaVersion'] == 1 and owned['target'] in ['duo', 'duo-27-1']
    assert owned['suite'] == environment['ARTIFACT_SUITE']
    assert action in ACTIONS and (action == 'observe' or owned['suite'] == 'duo-postures')
    assert owned['target'] == environment['ARTIFACT_DEVICE_TARGET']
    assert owned['runID'] == environment['GITHUB_RUN_ID']
    assert owned['runAttempt'] == environment['GITHUB_RUN_ATTEMPT']
    assert owned['infrastructureSource'] == source
    assert owned['source'] == environment['ARTIFACT_SOURCE_SHA']
    assert re.fullmatch(r'[0-9a-f]{40}', owned['source'])
    assert re.fullmatch(r'[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}', owned['udid'])
    label = 'Duo' if owned['target'] == 'duo' else 'Duo-27-1'
    assert owned['name'] == f"AgentsDock-{label}-Artifact-QA-{owned['runID']}-{owned['runAttempt']}"
    assert owned['deviceType'] == 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo'
    matches = [(runtime, device) for runtime, devices in inventory['devices'].items()
               for device in devices if device['udid'].lower() == owned['udid'].lower()]
    assert len(matches) == 1
    assert sum(candidate['name'] == owned['name'] for devices in inventory['devices'].values() for candidate in devices) == 1
    runtime, device = matches[0]
    assert runtime == owned['runtime'] and device['name'] == owned['name']
    assert device['state'] == 'Booted' and device.get('isAvailable') is True
    assert device['deviceTypeIdentifier'] == owned['deviceType']
    injected = {
        'DEVICEHUB_QA_SUITE': owned['suite'], 'DEVICEHUB_QA_ACTION': action,
        'DEVICEHUB_QA_HOSTED': '1', 'DEVICEHUB_QA_DEVICE_NAME': owned['name'],
        'DEVICEHUB_QA_DEVICE_UUID': owned['udid'], 'DEVICEHUB_QA_APP': str(devicehub),
        'DEVICEHUB_QA_RUN_ID': owned['runID'], 'DEVICEHUB_QA_SOURCE': source,
        'DEVICEHUB_QA_RUN_ATTEMPT': owned['runAttempt'], 'DEVICEHUB_QA_TARGET': owned['target'],
        'DEVICEHUB_QA_ARTIFACT_SOURCE': owned['source'],
        'DEVICEHUB_QA_RUNNER_TEMP': str(Path(environment['RUNNER_TEMP']).resolve()),
        'DEVICEHUB_QA_EVIDENCE_DIR': str(Path(environment['RUNNER_TEMP']).resolve() / 'agentsdock-ios-artifact-native-qa'),
    }
    if pid is not None:
        assert isinstance(pid, int) and pid > 0
        injected['DEVICEHUB_QA_VERIFIED_PID'] = str(pid)
    return injected


def configure(data, owned, inventory, environment, devicehub, action="observe", pid=None):
    injected = verified_environment(owned, inventory, environment, devicehub, action, pid)
    count = 0

    def visit(value):
        nonlocal count
        if isinstance(value, dict):
            if 'DeviceHubDiscoveryTests.xctest' in value.get('TestBundlePath', ''):
                value.setdefault('EnvironmentVariables', {}).update(injected)
                value['OnlyTestIdentifiers'] = ['DeviceHubDiscoveryTests/testDiscoverOwnedDevice']
                value.pop('SkipTestIdentifiers', None)
                value['ParallelizationEnabled'] = False
                count += 1
            for nested in value.values():
                visit(nested)
        elif isinstance(value, list):
            for nested in value:
                visit(nested)
    visit(data)
    assert count == 1
    return data


def discovery_inventory(owned, receipt_file, direct):
    # The seed step already read the live simulator inventory twice. The later
    # physical action also rechecks the exact UUID-bearing selected sidebar row.
    seed = receipt_file.with_name('offline-app-stop.json')
    if direct and seed.is_file():
        assert seed.resolve() == seed, 'Unexpected fixture inventory path'
        cached = json.loads(seed.read_text()).get('postureInventory')
        if cached is not None:
            assert all(cached[key] == owned[key] for key in ['runID', 'runAttempt', 'source', 'runtime']), 'Cached identity differs'
            assert cached['uniqueName'] is True, 'Owned simulator name was ambiguous'
            return {'devices': {cached['runtime']: [cached['device']]}}
    # Discovery-only jobs and optional fixture failures may have no cached row.
    response = subprocess.run(['xcrun', 'simctl', 'list', 'devices', '--json'], check=True,
                              capture_output=True, text=True, timeout=120)
    return json.loads(response.stdout)


def verified_process(devicehub):
    expected = str(devicehub / 'Contents/MacOS/DeviceHub')
    def current():
        rows = subprocess.run(['/bin/ps', '-A', '-o', 'pid=,comm='], check=True,
                              text=True, capture_output=True, timeout=30).stdout.splitlines()
        matches = [int(parts[0]) for row in rows if len(parts := row.strip().split(None, 1)) == 2 and parts[1] == expected]
        assert len(matches) <= 1, 'Ambiguous Device Hub process'
        return matches[0] if matches else None
    pid = current()
    if pid:
        return pid
    launch = subprocess.run(['/usr/bin/open', '-a', str(devicehub)], check=False, capture_output=True, timeout=90)
    deadline = time.monotonic() + 75
    while time.monotonic() < deadline:
        pid = current()
        if pid:
            return pid
        time.sleep(.5)
    raise ValueError('Selected Device Hub executable did not start; open exit ' + str(launch.returncode))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, nargs='?')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--direct-ax', action='store_true')
    parser.add_argument('--session-pid', type=int)
    parser.add_argument('--action', choices=sorted(ACTIONS), default='observe')
    parser.add_argument('--owned-device', type=Path, required=True)
    args = parser.parse_args()
    stage = 'validate-host-and-receipt'
    try:
        environment = dict(os.environ)
        # Do not probe processes, Xcode or Simulator on an ordinary local Mac.
        assert environment['GITHUB_ACTIONS'] == 'true' and environment['RUNNER_ENVIRONMENT'] == 'github-hosted'
        assert environment['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
        assert environment['ARTIFACT_SUITE'] in {'devicehub-discovery', 'duo-postures'}
        assert environment['ARTIFACT_DEVICE_TARGET'] in ['duo', 'duo-27-1']
        assert sys.platform == 'darwin'
        temporary = Path(environment['RUNNER_TEMP']).resolve()
        product_root = temporary / 'agentsdock-devicehub-ui-runner' / 'DerivedData' / 'Build' / 'Products'
        if args.direct_ax:
            assert environment['ARTIFACT_SUITE'] == 'duo-postures' and not args.input and not args.output
            assert args.session_pid and args.session_pid > 0 and args.action == 'observe'
        else:
            assert args.input and args.output
            assert args.input.resolve().is_relative_to(product_root)
            assert args.output.parent.resolve() == args.input.parent.resolve()
            assert not args.output.exists() and not args.output.is_symlink()
        assert args.owned_device.resolve() == temporary / 'agentsdock-ios-artifact-native-qa' / 'owned-device.json'
        assert not args.owned_device.is_symlink()
        assert args.owned_device.is_file()
        assert args.owned_device.parent == args.owned_device.parent.resolve()
        owned = json.loads(args.owned_device.read_text())
        assert owned['target'] == environment['ARTIFACT_DEVICE_TARGET']
        developer = Path(environment['DEVELOPER_DIR']).resolve()
        assert developer.name == 'Developer' and developer.parent.name == 'Contents'
        devicehub = developer.parent / 'Applications' / 'DeviceHub.app'
        info = plistlib.loads((devicehub / 'Contents' / 'Info.plist').read_bytes())
        assert info['CFBundleIdentifier'] == 'com.apple.dt.Devices'
        stage = 'read-owned-simulator-inventory'
        inventory = discovery_inventory(owned, args.owned_device, args.direct_ax)
        stage = 'validate-simulator-and-run-identity'
        verified_environment(owned, inventory, environment, devicehub, args.action)
        stage = 'resolve-selected-devicehub-executable'
        pid = verified_process(devicehub)
        stage = 'start-verified-control'
        if args.direct_ax:
            injected = verified_environment(owned, inventory, environment, devicehub, args.action, pid)
            injected['DEVICEHUB_QA_APP_PID'] = str(args.session_pid)
            os.execve('/usr/bin/xcrun', ['/usr/bin/xcrun', 'swift', str(Path(__file__).with_name('owned_posture.swift'))],
                      {**environment, **injected})
        data = configure(plistlib.loads(args.input.read_bytes()), owned, inventory, environment, devicehub, args.action, pid)
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
            plistlib.dump(data, stream)
    except (AssertionError, KeyError, OSError, ValueError, TypeError, subprocess.SubprocessError) as error:
        frame = traceback.extract_tb(error.__traceback__)[-1]
        detail = str(error)[:600] or (frame.line or 'missing diagnostic')
        parser.error(f'{stage}: {type(error).__name__} at {Path(frame.filename).name}:{frame.lineno}: {detail}')
    print(args.output)


if __name__ == '__main__':
    main()
