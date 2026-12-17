import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('release_policy',pathlib.Path(__file__).with_name('release.py'))
policy=importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)

FAILED_MERGE = {'number': 7, 'merge_commit_sha': '01755205c4bec1b574591243eb596a48a35863be'}

class ReleaseGates(unittest.TestCase):
    def test_metadata_only_requires_a_release_version_edit(self):
        before = 'package release\nconst Version = "1.0.0" // x-release-please-version'
        after = before.replace('1.0.0', '1.1.0')
        paths = '\n'.join(['CHANGELOG.md', '.release-please-manifest.json', 'internal/release/version.go'])
        with patch.object(policy, 'run', side_effect=['base', paths, before, after]):
            self.assertTrue(policy.metadata_only('origin/main', 'HEAD'))
        with patch.object(policy, 'run', side_effect=['base', paths + '\ncmd/rum/main.go']):
            self.assertFalse(policy.metadata_only('origin/main', 'HEAD'))
        with patch.object(policy, 'run', side_effect=['base', 'CHANGELOG.md']):
            self.assertFalse(policy.metadata_only('origin/main', 'HEAD'))
        with patch.object(policy, 'run', side_effect=['base', paths, before, after + '\nvar changed = true']):
            self.assertFalse(policy.metadata_only('origin/main', 'HEAD'))

    def test_no_publish_from_wrong_checkout(self):
        with patch.object(policy,'version_at',return_value='1.0.0'), patch.object(policy,'run',return_value='other'), patch.object(policy,'api') as api:
            with self.assertRaisesRegex(RuntimeError,'checkout'):
                policy.publish('approved','1.0.0','1')
            api.assert_not_called()

    def test_no_publish_incomplete_distribution(self):
        with tempfile.TemporaryDirectory() as root:
            directory=pathlib.Path(root)/'build/native/1.0.0'
            directory.mkdir(parents=True)
            (directory/'checksums.json').write_text(json.dumps({'version':'1.0.0','source_commit':'approved','channel':'stable','files':{}}))
            import os
            old=os.getcwd()
            try:
                os.chdir(root)
                with patch.object(policy,'version_at',return_value='1.0.0'),patch.object(policy,'run',return_value='approved'),patch.object(policy,'api') as api:
                    with self.assertRaisesRegex(RuntimeError,'Incomplete'):
                        policy.publish('approved','1.0.0','1')
                    api.assert_not_called()
            finally:
                os.chdir(old)

    def test_pending_release_uses_merge_sha_not_latest_main(self):
        with patch.object(policy,'baseline',return_value='v0.9.0'),patch.object(policy,'pending',return_value=[{'merge_commit_sha':'fixed','number':7}]),patch.object(policy,'version_at',return_value='1.0.0'),patch.object(policy,'run',return_value=json.dumps({'version':'1.0.0'})),patch.object(policy,'output') as output:
            policy.plan()
            self.assertEqual(output.call_args.args[0],{'publish':True,'prepare':False,'sha':'fixed','version':'1.0.0','pr':7})

    def candidate_plan(self, merges, versions, impact, source):
        def run(*args):
            if args == ('git', 'rev-parse', 'HEAD'):
                return 'head'
            self.assertEqual(args, ('go', 'run', './cmd/release-plan', '--base', 'v1.4.0', '--source', source))
            return json.dumps({'version': impact, 'releasable': True})

        with patch.object(policy, 'baseline', return_value='v1.4.0'), \
                patch.object(policy, 'pending', return_value=merges), \
                patch.object(policy, 'version_at', side_effect=versions), \
                patch.object(policy, 'run', side_effect=run), patch.object(policy, 'output') as output:
            policy.plan()
            output.assert_called_once()
            return output.call_args.args[0]

    def test_retired_candidate_prepares_successor_from_published_base(self):
        result = self.candidate_plan([FAILED_MERGE], ['1.5.0'], '2.0.0', 'head')
        self.assertEqual(result, {'publish': False, 'prepare': True, 'sha': 'head', 'version': '2.0.0', 'pr': 0})
        with self.assertRaisesRegex(RuntimeError, 'newer'):
            self.candidate_plan([FAILED_MERGE], ['1.5.0'], '1.5.0', 'head')

    def test_retirement_does_not_skip_other_merges(self):
        for candidate in [dict(FAILED_MERGE, number=8), dict(FAILED_MERGE, merge_commit_sha='other')]:
            sha = candidate['merge_commit_sha']
            result = self.candidate_plan([candidate], ['1.5.0'], '1.5.0', sha)
            self.assertEqual(result, {'publish': True, 'prepare': False, 'sha': sha,
                                      'version': '1.5.0', 'pr': candidate['number']})

    def test_superseding_release_still_pins_merged_sha(self):
        merges = [FAILED_MERGE, {'number': 8, 'merge_commit_sha': 'next'}]
        result = self.candidate_plan(merges, ['1.5.0', '2.0.0'], '2.0.0', 'next')
        self.assertEqual(result, {'publish': True, 'prepare': False, 'sha': 'next', 'version': '2.0.0', 'pr': 8})
        with self.assertRaisesRegex(RuntimeError, 'newer'):
            self.candidate_plan(merges, ['1.5.0', '1.5.0'], '1.5.0', 'next')
        with self.assertRaisesRegex(RuntimeError, 'understates'):
            self.candidate_plan(merges, ['1.5.0', '1.6.0'], '2.0.0', 'next')

    def test_understated_release_rejected(self):
        with patch.object(policy,'baseline',return_value='v0.9.0'),patch.object(policy,'pending',return_value=[{'merge_commit_sha':'fixed','number':7}]),patch.object(policy,'version_at',return_value='0.10.0'),patch.object(policy,'run',return_value=json.dumps({'version':'1.0.0'})):
            with self.assertRaisesRegex(RuntimeError,'understates'):
                policy.plan()

    def test_manifest_mismatch_rejected(self):
        with patch.object(policy,'run',side_effect=['const Version = "1.0.0"','{".":"0.9.0"}']):
            with self.assertRaisesRegex(RuntimeError,'manifest differ'):
                policy.version_at('fixed')

if __name__=='__main__':unittest.main()
