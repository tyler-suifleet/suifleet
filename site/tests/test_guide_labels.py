"""Current written instructions and recorder selectors must follow console labels."""
import json
from pathlib import Path
import re
import sys
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'site'))
import build


def navigation():
    layout = (ROOT / 'dapp/src/components/ConsoleNavigation.tsx').read_text()
    return dict(re.findall(r'href: "([^"]+)",\s*label: "([^"]+)"', layout))


def console_path(route):
    """The menu entry a guide link opens; deep links may add ?query or #section."""
    return '/' + re.split(r'[?#]', route, maxsplit=1)[0].strip('/')


def funds_label():
    """The heading Billing gives the device funds section (formerly its own budgets page)."""
    funds = (ROOT / 'dapp/src/components/BillingFunds.tsx').read_text()
    match = re.search(r'<section id="funds"[^>]*>.*?<h2 id="funds-heading"[^>]*>([^<]+)</h2>', funds, re.S)
    assert match, 'Billing funds heading not found'
    return match[1]


class GuideLabelsTest(unittest.TestCase):
    def test_guide_routes_and_sidebar_actions_use_current_labels(self):
        nav = navigation()
        steps = json.loads((ROOT / 'site/guide/steps.json').read_text())['steps']
        for step in steps:
            route = console_path(step['console_route'])
            self.assertIn(route, nav)
            self.assertEqual(step['console_label'], nav[route], step['id'])
            for action in step['actions']:
                for label in re.findall(r'Choose (.*?) in the sidebar', action):
                    self.assertIn(label, nav.values(), step['id'])
        recorder = (ROOT / 'site/guide/record_guide.cjs').read_text()
        sidebar = re.findall(r'h\.sidebar\(["\']([^"\']+)["\']\)', recorder)
        self.assertTrue(sidebar)
        for label in sidebar:
            self.assertIn(label, nav.values())
        # Every former page the guide used is now reached through the new menu.
        self.assertEqual(set(sidebar), {'Billing', 'Devices', 'Software', 'Updates', 'Settings'})
        for retired in ('/budget', '/enrollment', '/access', '/firmware', '/rollouts', '/deployments',
                        '/handover', '/entitlements'):
            self.assertNotIn(retired, nav)

    def test_merged_steps_link_to_the_sections_that_replaced_their_pages(self):
        by_id = {s['id']: s for s in json.loads((ROOT / 'site/guide/steps.json').read_text())['steps']}
        label = funds_label()
        self.assertEqual(label, 'Funds for your devices')
        self.assertEqual(by_id['fund']['console_route'], 'billing/#funds')
        self.assertIn(f'go to {label}', by_id['fund']['actions'][0])
        billing = (ROOT / 'dapp/src/app/billing/page.tsx').read_text()
        self.assertIn('<PageHeader title="Billing"', billing)
        self.assertIn('<BillingFunds />', billing)
        recorder = (ROOT / 'site/guide/record_guide.cjs').read_text()
        self.assertIn(f'name: "{label}", exact: true', recorder)
        self.assertIn(f'label="Billing → {label}"', (ROOT / 'dapp/src/app/budget/page.tsx').read_text())

        devices = (ROOT / 'dapp/src/app/devices/page.tsx').read_text()
        self.assertEqual(by_id['enroll-batch']['console_route'], 'devices/?add=1')
        self.assertIn('query.get("add") === "1"', devices)
        self.assertIn('>Add devices</button>', devices)
        self.assertIn('click Add devices', by_id['enroll-batch']['actions'][0])
        add = (ROOT / 'dapp/src/components/AddDevices.tsx').read_text()
        for heading in ('1. Enrollment batch', '2. Add devices', '3. Register and enroll'):
            self.assertIn(f'>{heading}</h3>', add)
            self.assertIn(heading, ' '.join(by_id['enroll-batch']['actions']))
        self.assertIn('>Create batch</button>', add)

        software = (ROOT / 'dapp/src/app/components/page.tsx').read_text()
        self.assertEqual(by_id['access-policy']['console_route'], 'components/#access')
        self.assertIn('<details id="access"', software)
        self.assertIn('Who can open private releases', by_id['access-policy']['actions'][0])
        self.assertIn('>Who can open private releases</h2>', (ROOT / 'dapp/src/components/AccessPolicies.tsx').read_text())

        updates = (ROOT / 'dapp/src/components/updates/NewUpdate.tsx').read_text()
        self.assertEqual(by_id['deploy-group']['console_route'], 'updates/')
        self.assertEqual(by_id['staged-rollout']['console_route'], 'updates/')
        for choice in ('Update all now', 'Roll out gradually'):
            self.assertIn(f'"{choice}"', updates)
        self.assertIn('Update all now', ' '.join(by_id['deploy-group']['actions']))
        self.assertIn('Roll out gradually', ' '.join(by_id['staged-rollout']['actions']))
        self.assertIn('>Start next batch</button>', (ROOT / 'dapp/src/components/updates/ActiveRollouts.tsx').read_text())

    def test_storage_creation_action_matches_button(self):
        steps = json.loads((ROOT / 'site/guide/steps.json').read_text())['steps']
        fund = next(step for step in steps if step['id'] == 'fund')
        action = next(action for action in fund['actions'] if 'Create storage budget' in action)
        self.assertIn('Storage funds', action)
        self.assertIn('>Create storage budget</button>', (ROOT / 'dapp/src/components/FleetBudget.tsx').read_text())
        funds = (ROOT / 'dapp/src/components/BillingFunds.tsx').read_text()
        self.assertIn('>Storage funds</h3>', funds)
        self.assertIn('<StoragePanel ', funds)
        self.assertIn('<FundingSection ', funds)
        limits = 'Spending limits and per-device balances'
        self.assertIn(f'>{limits}</summary>', funds)
        self.assertIn(limits, ' '.join(fund['actions']))
        planner = (ROOT / 'dapp/src/components/FundingPlanner.tsx').read_text()
        self.assertIn('Plan your device costs', planner)
        self.assertIn('<DepositForm compact ', planner)
        self.assertIn('Plan your device costs', ' '.join(fund['actions']))
        deposit = (ROOT / 'dapp/src/components/FleetBudget.tsx').read_text()
        for label in ('Amount to add (SUI)', '"Add funds"'):
            self.assertIn(label, deposit)
        self.assertIn('Amount to add (SUI)', ' '.join(fund['actions']))
        self.assertTrue(any(action.startswith('Click Add funds') for action in fund['actions']))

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
        label = funds_label()
        for name in ('CUSTOMER_BUDGET.md', 'CUSTOMER_FLEET_SETTINGS.md', 'CUSTOMER_PRICING.md'):
            self.assertIn(f"**Billing** → **{label}**", (ROOT / 'docs' / name).read_text(), name)
        pages = json.loads((ROOT / 'site/docs/pages.json').read_text())
        budget_page = next(page for page in pages["pages"] if page["slug"] == "budget")
        self.assertEqual(budget_page["title"], label)
        self.assertIn(f'budget/">{label}</a>', (ROOT / 'site/src/pages/docs.html').read_text())

    def test_published_customer_guides_use_current_page_names(self):
        retired = ['Plans and billing', 'Device and storage budgets', 'Device capacity', 'Access policies',
                   'Software library', 'Deploy software', 'Deploy component', 'Administration',
                   'Fleet settings', '**Enrollment**', '**Components**', '**Rollouts**', '**Deployments**']
        pages = json.loads((ROOT / 'site/docs/pages.json').read_text())['pages']
        for page in pages:
            # Only console instructions are checked: the closing reference link may name an engineering document.
            text = (ROOT / page['source']).read_text().split('## Technical reference')[0]
            for name in retired:
                with self.subTest(page=page['slug'], name=name):
                    self.assertNotIn(f'**{name.strip("*")}**', text)
                    self.assertNotIn(name.strip('*') + ' page', text)
        titles = {page['slug']: page['title'] for page in pages}
        self.assertEqual(titles['access-policies'], 'Who can open private releases')
        self.assertEqual(titles['handover'], 'Transfer fleet ownership')
        docs = (ROOT / 'site/src/pages/docs.html').read_text()
        for slug, title in re.findall(r'\{\{docs_url\}\}([a-z0-9-]+)/">([^<]+)</a></li>', docs):
            self.assertEqual(title, titles[slug], slug)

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
