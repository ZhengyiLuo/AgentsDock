import copy
import importlib.util
import json
import tempfile
from unittest.mock import patch
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('configure_run', Path(__file__).with_name('configure_run.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DeviceHubConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.source = 'a' * 40
        self.environment = {'GITHUB_ACTIONS': 'true', 'RUNNER_ENVIRONMENT': 'github-hosted',
            'RUNNER_OS': 'macOS', 'RUNNER_ARCH': 'ARM64', 'GITHUB_REPOSITORY': 'ZhengyiLuo/AgentsDock',
            'GITHUB_EVENT_NAME': 'workflow_dispatch', 'ARTIFACT_SUITE': 'devicehub-discovery',
            'ARTIFACT_DEVICE_TARGET': 'duo-27-1', 'RUNNER_TEMP': '/runner/temp',
            'SOURCE_SHA': self.source, 'GITHUB_SHA': self.source, 'ARTIFACT_SOURCE_SHA': 'b' * 40,
            'GITHUB_RUN_ID': '1234', 'GITHUB_RUN_ATTEMPT': '1'}
        self.owned = {'schemaVersion': 1, 'target': 'duo-27-1', 'suite': 'devicehub-discovery', 'source': 'b' * 40,
            'infrastructureSource': self.source, 'runID': '1234', 'runAttempt': '1',
            'name': 'AgentsDock-Duo-27-1-Artifact-QA-1234-1',
            'udid': '00000000-0000-0000-0000-000000000001',
            'deviceType': 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo',
            'runtime': 'com.apple.CoreSimulator.SimRuntime.iOS-27-1'}
        self.device = {'name': self.owned['name'], 'udid': self.owned['udid'], 'state': 'Booted',
            'isAvailable': True, 'deviceTypeIdentifier': self.owned['deviceType']}
        self.inventory = {'devices': {self.owned['runtime']: [self.device]}}
        self.data = {'Target': {'TestBundlePath': '__TESTROOT__/DeviceHubDiscoveryTests.xctest',
            'SkipTestIdentifiers': ['DeviceHubDiscoveryTests'], 'ParallelizationEnabled': True}}

    def configured(self):
        return module.configure(copy.deepcopy(self.data), self.owned, self.inventory, self.environment,
                                '/Applications/SelectedXcode.app/Contents/Applications/DeviceHub.app')

    def test_exact_discovery_selector_preserves_generated_paths(self):
        output = self.configured()['Target']
        self.assertEqual(output['OnlyTestIdentifiers'], ['DeviceHubDiscoveryTests/testDiscoverOwnedDevice'])
        self.assertEqual(output['TestBundlePath'], self.data['Target']['TestBundlePath'])
        self.assertNotIn('SkipTestIdentifiers', output)
        self.assertFalse(output['ParallelizationEnabled'])
        self.assertEqual(output['EnvironmentVariables']['DEVICEHUB_QA_DEVICE_UUID'], self.owned['udid'])
        self.assertEqual(output['EnvironmentVariables']['DEVICEHUB_QA_EVIDENCE_DIR'],
                         '/runner/temp/agentsdock-ios-artifact-native-qa')
        self.assertEqual(output['EnvironmentVariables']['DEVICEHUB_QA_ARTIFACT_SOURCE'], self.owned['source'])

    def test_refuses_local_self_hosted_and_stale_sources(self):
        for key, value in [('GITHUB_ACTIONS', 'false'), ('RUNNER_ENVIRONMENT', 'self-hosted'),
                           ('GITHUB_SHA', 'c' * 40), ('GITHUB_RUN_ID', '9999'),
                           ('ARTIFACT_SOURCE_SHA', 'c' * 40)]:
            with self.subTest(key=key):
                previous = self.environment[key]
                self.environment[key] = value
                with self.assertRaises(AssertionError): self.configured()
                self.environment[key] = previous

    def test_refuses_other_suites_events_and_device_targets(self):
        for key, value in [('GITHUB_EVENT_NAME', 'push'), ('ARTIFACT_SUITE', 'server-setup'),
                           ('ARTIFACT_SUITE', 'layout'), ('ARTIFACT_DEVICE_TARGET', 'phone'),
                           ('ARTIFACT_DEVICE_TARGET', 'duo')]:
            with self.subTest(key=key, value=value):
                previous = self.environment[key]
                self.environment[key] = value
                with self.assertRaises(AssertionError): self.configured()
                self.environment[key] = previous

    def test_refuses_missing_duplicate_renamed_or_stopped_device(self):
        for key, value in [('state', 'Shutdown'), ('name', 'Unrelated device'),
                           ('isAvailable', False), ('deviceTypeIdentifier', 'Other')]:
            with self.subTest(key=key):
                previous = self.device[key]
                self.device[key] = value
                with self.assertRaises(AssertionError): self.configured()
                self.device[key] = previous
        self.inventory['devices'][self.owned['runtime']] = []
        with self.assertRaises(AssertionError): self.configured()
        self.inventory['devices'][self.owned['runtime']] = [self.device, self.device]
        with self.assertRaises(AssertionError): self.configured()

    def test_prepared_inventory_reuse_checks_run_and_source_without_another_simctl_call(self):
        cached = {k: self.owned[k] for k in ['runID', 'runAttempt', 'source', 'runtime']}
        cached.update(uniqueName=True, device=self.device)
        with tempfile.TemporaryDirectory() as folder, patch.object(module.subprocess, 'run', side_effect=AssertionError('unexpected new process')):
            receipt = Path(folder).resolve() / 'owned-device.json'
            seed = receipt.with_name('offline-app-stop.json')
            seed.write_text(json.dumps({'postureInventory': cached}))
            self.assertEqual(module.discovery_inventory(self.owned, receipt, True), self.inventory)
            for change in [{'runID': 'wrong'}, {'source': 'wrong'}, {'uniqueName': False}, {'runtime': 'wrong'}]:
                seed.write_text(json.dumps({'postureInventory': {**cached, **change}}))
                with self.assertRaises(AssertionError): module.discovery_inventory(self.owned, receipt, True)

    def test_actions_require_posture_suite_and_live_unique_name_and_uuid(self):
        def call(action):
            return module.configure(copy.deepcopy(self.data), self.owned, self.inventory, self.environment,
                                    '/Applications/SelectedXcode.app/Contents/Applications/DeviceHub.app', action, 2121)
        with self.assertRaises(AssertionError): call('open')
        self.owned['suite'] = self.environment['ARTIFACT_SUITE'] = 'duo-postures'
        self.assertEqual(call('rotate-left')['Target']['EnvironmentVariables']['DEVICEHUB_QA_ACTION'], 'rotate-left')
        with self.assertRaises(AssertionError): call('delete')
        self.inventory['devices'][self.owned['runtime']].append(dict(self.device, udid='other'))
        with self.assertRaises(AssertionError): call('closed')

    def test_refuses_multiple_test_targets(self):
        self.data['Other'] = copy.deepcopy(self.data['Target'])
        with self.assertRaises(AssertionError): self.configured()

    def test_refuses_receipt_from_other_suite_before_injecting_checkpoint_path(self):
        self.owned['suite'] = 'server-setup'
        with self.assertRaises(AssertionError): self.configured()


if __name__ == '__main__':
    unittest.main()
