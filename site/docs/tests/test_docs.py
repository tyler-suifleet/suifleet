import importlib.util
import json
from pathlib import Path
import re
import tempfile
import unittest

SITE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("docs_build", SITE / "build.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class DocsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name) / "output"

    def test_public_host_origins_are_consistent_and_private_origins_refused(self):
        build.build(self.out,{'origin':'https://help.example.org','website_url':'https://www.example.org','app_url':'https://app.example.org/'})
        index=(self.out/'index.html').read_text()
        self.assertIn('href="https://help.example.org/',index)
        self.assertIn('href="https://app.example.org/',index)
        self.assertIn('href="https://www.example.org/',index)
        self.assertIn('https://help.example.org/sitemap.xml',(self.out/'robots.txt').read_text())
        self.assertNotIn('https://docs.suifleet.io',(self.out/'sitemap.xml').read_text())
        for bad in ['http://example.org','https://localhost','https://172.27.90.223','https://example.org/path','https://name:secret@example.org','https://example.org/?key=secret']:
            with self.subTest(bad=bad),self.assertRaises(ValueError):build.build(self.out,{'origin':bad})
        with self.assertRaises(ValueError):build.build(self.out,{'unknown':'https://example.org'})

    def test_reproducible_curated_site_and_console_links(self):
        build.build(self.out)
        first = (self.out / "SHA256SUMS").read_bytes()
        build.build(self.out)
        self.assertEqual(first, (self.out / "SHA256SUMS").read_bytes())
        sources = {p["source"] for p in build.catalog()}
        self.assertFalse(any("tracking" in p or "COORDINATION" in p or "AGENTS" in p for p in sources))
        index = json.loads((self.out / "search.json").read_text())
        self.assertEqual(len(index), len(build.catalog()))
        self.assertTrue(any("provisioning" in p["text"] for p in index))
        console = (build.ROOT / "dapp/src/components/FirstRun.tsx").read_text()
        # FirstRun uses the shared, configurable docs origin. Validate the
        # actual helper arguments against the built pages rather than requiring
        # production-host literals (which break public evaluation previews).
        self.assertIn('import { docsUrl } from "@/lib/device-client";', console)
        links = re.findall(r'\bdocsUrl\("([^"\s]+)"\)', console)
        self.assertGreaterEqual(len(links), 3)
        self.assertTrue({"install", "enrollment", "components"}.issubset(links))
        for link in links:
            self.assertTrue((self.out / link.strip("/") / "index.html").is_file(), link)

    def test_device_client_app_anchors_are_rendered(self):
        build.build(self.out)
        source = (build.ROOT / "dapp/src/lib/device-client.ts").read_text()
        sections = source.split("export const GUIDE_SECTIONS = {", 1)[1].split("} as const", 1)[0]
        anchors = re.findall(r': "([^" ]+)"', sections)
        self.assertGreaterEqual(len(anchors), 10)
        doc = build.Links()
        doc.feed((self.out / "device-client/index.html").read_text())
        for anchor in anchors:
            self.assertIn(anchor, doc.ids)
        self.assertIn('/device-client/', (self.out / "install/index.html").read_text())
        self.assertIn('docs/INSTALL_DEVICE_CLIENT.md', {p["source"] for p in build.catalog()})

    def test_customer_contract_and_setup_handoff(self):
        build.build(self.out)
        for page in build.catalog():
            text = (build.ROOT / page["source"]).read_text()
            with self.subTest(page=page["slug"]):
                self.assertNotRegex(text, r"SF-\d+")
                self.assertIn("## Prerequisites", text)
                self.assertRegex(text, r"## Expected result")
                self.assertRegex(text, r"## Recovery")
                self.assertIn("## Technical reference", text)
                self.assertNotRegex(page["title"], r"SF-\d+")
        setup = (self.out / "device-client/index.html").read_text()
        for phrase in ["Download connection settings", "device_object_id", "device_cap_id", "signer.toml", "config.toml"]:
            self.assertIn(phrase, setup)
        self.assertNotIn("Download deployment.json", setup)
        helper = (build.ROOT / "dapp/src/components/DeviceClientHelp.tsx").read_text()
        self.assertIn(">Download connection settings</button>", helper)
        devices = (build.ROOT / "dapp/src/app/devices/page.tsx").read_text()
        self.assertIn(">Register by address</button>", devices)
        # All three entry points retain the ID handoff, not just the deep guide.
        for slug in ["install", "enrollment", "deployment-manifest"]:
            text = (self.out / slug / "index.html").read_text()
            self.assertIn("DeviceCap", text)
        # Engineering histories stay linked as reference, outside search/pages.
        self.assertNotIn("docs/ENROLLMENT.md", {p["source"] for p in build.catalog()})
        self.assertIn("/blob/main/docs/ENROLLMENT.md", (self.out / "enrollment/index.html").read_text())

    def test_handover_guide_matches_console_controls(self):
        guide = (build.ROOT / "docs/CUSTOMER_HANDOVER.md").read_text()
        # Administration moved into Settings → Advanced → Transfer fleet ownership.
        console = (build.ROOT / "dapp/src/components/TransferOwnership.tsx").read_text()
        settings = (build.ROOT / "dapp/src/app/settings/page.tsx").read_text()
        navigation = (build.ROOT / "dapp/src/components/ConsoleNavigation.tsx").read_text()
        self.assertRegex(navigation, r'href: "/settings",\s*label: "Settings"')
        self.assertIn('id: "advanced", title: "Advanced"', settings)
        self.assertRegex(settings, r'id="transfer-ownership"[^>]*>\s*\{advancedOpened && <TransferOwnership />\}')
        self.assertIn("**Settings** → **Advanced** → **Transfer fleet ownership**", guide)
        for label in ["Transfer fleet ownership", "Choose what to transfer",
                      "New administrator’s account address", "Resources you manage",
                      "Advanced: specify additional resources", "Additional resource list",
                      "Create transfer request", "Transfer reference", "Review transfer",
                      "Accept as new administrator", "Finish transfer"]:
            with self.subTest(label=label):
                self.assertIn(label, guide)
                self.assertIn(label, console)
        self.assertIn("Transfer next N resources", guide)
        self.assertIn("Transfer next {Math.min(pending.length, 16)} resources", console)
        for stale in ["Fleet handover", "Handover ID", "Confirm as recipient", "**Finish**", "**Administration**"]:
            self.assertNotIn(stale, guide)

    def test_links_fail_on_missing_page_and_anchor(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            build.check(self.out)
        build.build(self.out)
        page = self.out / "install/index.html"
        original = page.read_text()
        for bad in ("/missing/", "/enrollment/#missing"):
            page.write_text(original + '<a href="' + bad + '">bad</a>')
            with self.assertRaisesRegex(ValueError, "broken"):
                build.check(self.out)

    def test_renderer_preserves_structure_and_safe_named_anchors(self):
        rendered = build.render('# Title\n\n## Heading\n\n## Heading\n\n<a id="stable"></a>\n\n<script>alert(1)</script>\n\n| A | B |\n|---|---|\n| one | two |\n\n~~~sh\necho "<x>"\n~~~\n', "docs/INSTALL.md", build.catalog())
        for expected in ('id="heading"', 'id="heading-1"', '<a id="stable"></a>', "<table>", "<pre>", "&lt;script&gt;", "&lt;x&gt;"):
            self.assertIn(expected, rendered)
        self.assertNotIn("<script>", rendered)

    def test_repository_links_and_sources_are_validated(self):
        pages = build.catalog()
        self.assertEqual(build.rewrite_url("CUSTOMER_ENROLLMENT.md#steps", "docs/CUSTOMER_INSTALL.md", pages), "/enrollment/#steps")
        self.assertIn("/blob/main/suifleet-edge/config.example.toml", build.rewrite_url("../suifleet-edge/config.example.toml", "docs/INSTALL.md", pages))
        for bad in ("MISSING.md", "../../../../../etc/passwd", "javascript:alert(1)"):
            with self.assertRaises(ValueError):
                build.rewrite_url(bad, "docs/INSTALL.md", pages)

    def test_build_does_not_erase_unowned_output(self):
        self.out.mkdir()
        keep = self.out / "important"
        keep.write_text("keep")
        with self.assertRaises(ValueError):
            build.build(self.out)
        self.assertEqual(keep.read_text(), "keep")
        with self.assertRaises(ValueError):
            build.build(SITE)

    def test_no_remote_embeds_or_tracking(self):
        build.build(self.out)
        for path in self.out.rglob("*.html"):
            doc = build.Links()
            doc.feed(path.read_text())
            self.assertNotRegex(path.read_text(), r'<(?:script|img)[^>]+src="https?:')
        script = (self.out / "assets/search.js").read_text()
        self.assertNotIn("innerHTML", script)
        self.assertNotIn("localStorage", script)
        self.assertIn('fetch("/search.json")', script)


if __name__ == "__main__":
    unittest.main()
