"""Current written instructions must follow console labels and controls."""
import json
from pathlib import Path
import re
import sys
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'site'))
import build


class GuideLabelsTest(unittest.TestCase):
    def test_guide_routes_and_sidebar_actions_use_current_labels(self):
        layout = (ROOT / 'dapp/src/components/ConsoleNavigation.tsx').read_text()
        nav = dict(re.findall(r'href: "([^"]+)",\s*label: "([^"]+)"', layout))
        steps = json.loads((ROOT / 'site/guide/steps.json').read_text())['steps']
        for step in steps:
            route = '/' + step['console_route'].strip('/')
            self.assertIn(route, nav)
            self.assertEqual(step['console_label'], nav[route], step['id'])
            for action in step['actions']:
                for label in re.findall(r'Choose (.*?) in the sidebar', action):
                    self.assertIn(label, nav.values(), step['id'])

    def test_billing_funding_actions_match_mounted_controls(self):
        steps = json.loads((ROOT / 'site/guide/steps.json').read_text())['steps']
        fund = next(step for step in steps if step['id'] == 'fund')
        billing = (ROOT / 'dapp/src/app/billing/page.tsx').read_text()
        self.assertEqual(fund['console_route'], 'billing/')
        self.assertIn('<PageHeader title="Billing"', billing)
        self.assertIn('<BillingFunds />', billing)

        funds = (ROOT / 'dapp/src/components/BillingFunds.tsx').read_text()
        self.assertIn('<FundingSection ', funds)
        self.assertIn('<StoragePanel ', funds)
        for label in ('Funds for your devices', 'Spending limits and per-device balances', 'Storage funds'):
            self.assertIn(label, funds)
            self.assertTrue(any(label in action for action in fund['actions']), label)

        planner = (ROOT / 'dapp/src/components/FundingPlanner.tsx').read_text()
        self.assertIn('<DepositForm compact ', planner)
        controls = (ROOT / 'dapp/src/components/FleetBudget.tsx').read_text()
        deposit = next(action for action in fund['actions'] if 'Add funds' in action)
        for label in ('Amount to add (SUI)', 'Add funds'):
            self.assertIn(label, deposit)
            self.assertIn(label, controls)
        storage = next(action for action in fund['actions'] if 'Create storage budget' in action)
        self.assertIn('Storage funds', storage)
        self.assertIn('>Create storage budget</button>', controls)

    def test_current_guide_sources_have_no_obsolete_budget_terms(self):
        for name in ('steps.json', 'lessons.json', 'narration.json', 'record_guide.cjs'):
            text = (ROOT / 'site/guide' / name).read_text()
            for obsolete in ('network budget', 'fleet budget'):
                self.assertNotIn(obsolete, text.casefold(), name)

    def test_customer_docs_use_current_budget_labels(self):
        paths = sorted((ROOT / 'docs').glob('CUSTOMER_*.md'))
        paths += [ROOT / 'site/docs/pages.json', ROOT / 'site/src/pages/docs.html']
        for path in paths:
            with self.subTest(path=str(path.relative_to(ROOT))):
                self.assertNotRegex(path.read_text().casefold(), r'\b(?:network|fleet) budget\b')
        for name in ('CUSTOMER_BUDGET.md', 'CUSTOMER_FLEET_SETTINGS.md', 'CUSTOMER_PRICING.md'):
            guide = (ROOT / 'docs' / name).read_text()
            self.assertIn('**Billing**', guide, name)
            self.assertIn('**Funds for your devices**', guide, name)
        pages = json.loads((ROOT / 'site/docs/pages.json').read_text())
        budget_page = next(page for page in pages['pages'] if page['slug'] == 'budget')
        index = (ROOT / 'site/src/pages/docs.html').read_text()
        self.assertIn(f'{{{{docs_url}}}}budget/">{budget_page["title"]}</a>', index)

    def test_current_dapp_surfaces_have_no_obsolete_budget_terms(self):
        for directory in ('app', 'components'):
            for path in sorted((ROOT / 'dapp/src' / directory).rglob('*')):
                if path.suffix not in ('.ts', '.tsx'):
                    continue
                for number, line in enumerate(path.read_text().splitlines(), 1):
                    # Developer comments are not customer-facing copy.
                    if line.lstrip().startswith(('//', '/*', '*', '{/*')):
                        continue
                    with self.subTest(path=str(path.relative_to(ROOT)), line=number):
                        self.assertNotRegex(line.casefold(), r'\b(?:network|fleet) budget\b')

    def test_recorded_snapshot_remains_digest_checked(self):
        manifest = build.load_json(ROOT / 'site/media/guide/videos.json')
        original = build.sha256
        for name in ('lessons.json', 'video-test.Dockerfile'):
            snapshot = ROOT / 'site/guide/recorded' / name
            with self.subTest(name=name), mock.patch.object(
                build, 'sha256', side_effect=lambda path: '0' * 64 if path == snapshot else original(path)
            ):
                with self.assertRaisesRegex(build.BuildError, 'source/artwork'):
                    build.videos_by_step()
        with self.assertRaisesRegex(build.BuildError, 'Invalid guide script snapshot'):
            build.recorded_guide_source({'script_snapshot': '../untrusted'}, 'site/guide/lessons.json')
        self.assertEqual(manifest['tutorial_production']['script_snapshot'], 'site/guide/recorded')
