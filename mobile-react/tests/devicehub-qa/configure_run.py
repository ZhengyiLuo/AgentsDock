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


def configure(data, owned, inventory, environment, devicehub):
    assert environment['GITHUB_ACTIONS'] == 'true'
    assert environment['RUNNER_ENVIRONMENT'] == 'github-hosted'
    assert environment['RUNNER_OS'] == 'macOS' and environment['RUNNER_ARCH'] == 'ARM64'
    assert environment['GITHUB_REPOSITORY'] == 'ZhengyiLuo/AgentsDock'
    assert environment['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
    assert environment['ARTIFACT_SUITE'] == 'devicehub-discovery'
    source = environment['SOURCE_SHA']
    assert re.fullmatch(r'[0-9a-f]{40}', source) and source == environment['GITHUB_SHA']
    assert owned['schemaVersion'] == 1 and owned['target'] in ['duo', 'duo-27-1']
    assert owned['suite'] == 'devicehub-discovery'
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
    runtime, device = matches[0]
    assert runtime == owned['runtime'] and device['name'] == owned['name']
    assert device['state'] == 'Booted' and device.get('isAvailable') is True
    assert device['deviceTypeIdentifier'] == owned['deviceType']
    injected = {
        'DEVICEHUB_QA_HOSTED': '1', 'DEVICEHUB_QA_DEVICE_NAME': owned['name'],
        'DEVICEHUB_QA_DEVICE_UUID': owned['udid'], 'DEVICEHUB_QA_APP': str(devicehub),
        'DEVICEHUB_QA_RUN_ID': owned['runID'], 'DEVICEHUB_QA_SOURCE': source,
        'DEVICEHUB_QA_RUN_ATTEMPT': owned['runAttempt'], 'DEVICEHUB_QA_TARGET': owned['target'],
        'DEVICEHUB_QA_ARTIFACT_SOURCE': owned['source'],
        'DEVICEHUB_QA_RUNNER_TEMP': str(Path(environment['RUNNER_TEMP']).resolve()),
        'DEVICEHUB_QA_EVIDENCE_DIR': str(Path(environment['RUNNER_TEMP']).resolve() / 'agentsdock-ios-artifact-native-qa'),
    }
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--owned-device', type=Path, required=True)
    args = parser.parse_args()
    try:
        environment = dict(os.environ)
        # Do not probe processes, Xcode or Simulator on an ordinary local Mac.
        assert environment['GITHUB_ACTIONS'] == 'true' and environment['RUNNER_ENVIRONMENT'] == 'github-hosted'
        assert environment['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
        assert environment['ARTIFACT_SUITE'] == 'devicehub-discovery'
        assert environment['ARTIFACT_DEVICE_TARGET'] in ['duo', 'duo-27-1']
        assert sys.platform == 'darwin'
        temporary = Path(environment['RUNNER_TEMP']).resolve()
        product_root = temporary / 'agentsdock-devicehub-ui-runner' / 'DerivedData' / 'Build' / 'Products'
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
        inventory = json.loads(subprocess.run(['xcrun', 'simctl', 'list', 'devices', '--json'],
                               check=True, capture_output=True, text=True, timeout=20).stdout)
        data = configure(plistlib.loads(args.input.read_bytes()), owned, inventory, environment, devicehub)
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as stream:
            plistlib.dump(data, stream)
    except (AssertionError, KeyError, OSError, ValueError, TypeError, subprocess.SubprocessError):
        parser.error('refusing discovery: hosted provenance, live owned device, or runner paths were not verified')
    print(args.output)


if __name__ == '__main__':
    main()
