"""Offline tests for the suifleet.io site build and checker (SF-172).

    python3 -m unittest discover -s site/tests -v
"""
import hashlib
import io
import json
import re
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from unittest import mock

SITE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SITE))
import build  # noqa: E402
import check  # noqa: E402
import verify_served  # noqa: E402


def rewrite_sums(out):
    files = sorted(p for p in out.rglob("*") if p.is_file() and p.name != "SHA256SUMS")
    (out / "SHA256SUMS").write_text("".join(
        f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(out).as_posix()}\n" for p in files))


class SiteTest(unittest.TestCase):
    def test_guide_console_routes_and_labels_match_navigation(self):
        navigation = (SITE.parent / 'dapp/src/components/ConsoleNavigation.tsx').read_text()
        labels = dict(re.findall(r'href:\s*"([^"]+)"\s*,\s*label:\s*"([^"]+)"', navigation))
        self.assertIn('/components', labels)
        self.assertIn('/updates', labels)
        self.assertNotIn('/firmware', labels)
        for step in build.load_json(SITE / 'guide/steps.json')['steps']:
            # Deep links (?add=1, #funds) open a section of the page the menu entry names.
            route = '/' + re.split(r'[?#]', step['console_route'], maxsplit=1)[0].strip('/')
            with self.subTest(step=step['id']):
                self.assertIn(route, labels)
                self.assertEqual(step['console_label'], labels[route])

    def test_software_links_to_the_update_composer_and_results(self):
        steps = build.load_json(SITE / 'guide/steps.json')['steps']
        by_id = {step['id']: step for step in steps}
        self.assertEqual(by_id['publish-version']['console_route'], 'components/')
        dapp = SITE.parent / 'dapp/src'
        software = (dapp / 'app/components/page.tsx').read_text()
        self.assertRegex(software, r'href=\{`/updates\?componentVersion=[^`]+`\}[^>]*>Deploy this version</Link>')
        updates = (dapp / 'app/updates/page.tsx').read_text()
        self.assertIn('>New update</button>', updates)
        self.assertIn('<NewUpdate ', updates)
        self.assertIn('<UpdateHistory ', updates)
        self.assertIn('<ActiveRollouts ', updates)
        for step_id, destination in [('deploy-group', 'Update history'),
                                     ('staged-rollout', 'Active rollouts')]:
            with self.subTest(step=step_id):
                actions = ' '.join(by_id[step_id]['actions'])
                self.assertIn('New update', actions)
                self.assertIn(destination, actions)

    def test_batch_enrollment_explains_download_gate_and_historical_footage(self):
        step = next(s for s in build.load_json(SITE / 'guide/steps.json')['steps']
                    if s['id'] == 'enroll-batch')
        action = step['actions'][2]
        acknowledgment = 'I understand this download is the only copy of these credentials'
        self.assertIn(acknowledgment, action)
        self.assertLess(action.index(acknowledgment), action.index('click Download credentials'))
        self.assertIn('Tick', action)
        self.assertIn('only copy of the claim keys', action)
        guide = (self.out / 'guide/index.html').read_text()
        self.assertIn(acknowledgment, guide)

    def test_lesson_production_requires_reviewed_source_hashes(self):
        manifest=build.load_json(SITE/'media/guide/videos.json')
        manifest['tutorial_production']={'source_sha256':{'site/guide/lessons.json':'0'*64},'assets_sha256':{}}
        with mock.patch.object(build,'load_json',return_value=manifest):
            with self.assertRaisesRegex(build.BuildError,'lesson source/artwork'):
                build.videos_by_step()

    def test_lesson_production_rejects_unreviewed_spoken_text(self):
        manifest=build.load_json(SITE/'media/guide/videos.json')
        manifest['videos'][0]['narration']['cues'][0]['text']='Unreviewed narration.'
        original=build.load_json
        with mock.patch.object(build,'load_json',side_effect=lambda path:manifest if path==build.MEDIA/'guide/videos.json' else original(path)):
            with self.assertRaisesRegex(build.BuildError,'narration/source'):
                build.videos_by_step()

    def test_native_caption_digest_and_narration_timing_are_enforced(self):
        track = self.out / "media/guide/sign-in.en.vtt"
        guide = (self.out / "guide/index.html").read_text()
        manifest=json.loads((SITE/'media/guide/videos.json').read_text())
        video=next(v for v in manifest['videos'] if v['step']=='sign-in')
        self.assertIn(f'<track kind="captions" src="/media/guide/sign-in.en.vtt?v={video["captions_sha256"][:16]}" srclang="en" label="English">', guide)
        self.assertNotIn('label="English" default',guide)
        word=video['narration']['cues'][0]['text'].split()[0]
        self.assertIn(word,track.read_text())
        track.write_text(track.read_text().replace(word, 'Wrong narration.', 1))
        rewrite_sums(self.out)
        errors = self.errors(require_videos=True)
        self.assertTrue(any('captions differ from encoded narration' in e for e in errors), errors)
        self.assertTrue(any('does not match its recorded digest' in e for e in errors), errors)

    def test_sitemap_and_robots_use_canonical_origin(self):
        build.build(self.out)
        tree = ET.fromstring((self.out / "sitemap.xml").read_text())
        actual = {v.text for v in tree.findall("{*}url/{*}loc")}
        config = json.loads((SITE / "src/site.json").read_text())
        expected = {config["origin"] + v["path"] for v in config["pages"] if v["path"] != "/404.html" and not v.get("noindex")}
        self.assertEqual(actual, expected)
        self.assertIn("Sitemap: https://suifleet.io/sitemap.xml", (self.out / "robots.txt").read_text())

    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="sf172-site-"))
        self.addCleanup(shutil.rmtree, self.temp)
        self.out = self.temp / "dist"
        build.build(self.out)

    def edit(self, rel, old, new):
        path = self.out / rel
        text = path.read_text()
        self.assertIn(old, text)
        path.write_text(text.replace(old, new, 1))
        rewrite_sums(self.out)

    def errors(self, **kwargs):
        return check.check(self.out, **kwargs)

    def test_build_passes_checks(self):
        self.assertEqual(self.errors(), [])

    def test_build_is_reproducible(self):
        again = self.temp / "again"
        build.build(again)
        first = {p.relative_to(self.out): p.read_bytes() for p in self.out.rglob("*") if p.is_file()}
        second = {p.relative_to(again): p.read_bytes() for p in again.rglob("*") if p.is_file()}
        self.assertEqual(first, second)

    def test_every_configured_page_and_launch_link(self):
        config = json.loads((SITE / "src" / "site.json").read_text())
        for page in config["pages"]:
            html = build.output_path(self.out, page["path"]).read_text()
            self.assertIn(f'href="{config["app_url"]}"', html, page["path"])
        home = (self.out / "index.html").read_text()
        self.assertIn(">Open console<", home)
        guide = (self.out / "guide" / "index.html").read_text()
        steps = json.loads((SITE / "guide" / "steps.json").read_text())["steps"]
        self.assertEqual([s["id"] for s in steps][:3], ["sign-in", "capacity-plan", "fund"])
        for step in steps:
            self.assertIn(f'id="{step["id"]}"', guide)
            self.assertIn(f'href="{config["app_url"]}{step["console_route"]}"', guide)

    def test_advanced_guide_paths_are_explicitly_optional(self):
        steps = json.loads((SITE / "guide/steps.json").read_text())["steps"]
        by_id = {step["id"]: step for step in steps}
        guide = (self.out / "guide/index.html").read_text()
        for step_id in ("enroll-batch", "access-policy", "staged-rollout"):
            with self.subTest(step=step_id):
                summary = by_id[step_id]["summary"]
                self.assertTrue(summary.startswith("Optional "), summary)
                self.assertIn(summary, guide)

    def test_first_device_route_and_private_prerequisite_order(self):
        steps = build.load_json(SITE / 'guide/steps.json')['steps']
        ids = [s['id'] for s in steps]
        self.assertLess(ids.index('access-policy'), ids.index('publish-version'))
        by_id = {s['id']: s for s in steps}
        self.assertIn('first update', by_id['sign-in']['summary'])
        self.assertIn('steps marked optional can wait', by_id['sign-in']['summary'])
        self.assertIn('private access first', by_id['sign-in']['summary'])
        self.assertIn('not encrypted and can be read by anyone', by_id['publish-version']['summary'])
        self.assertNotIn('A catalog version deploys once', ' '.join(by_id['deploy-group']['actions']))
        self.assertIn('Library versions support', ' '.join(by_id['deploy-group']['actions']))
        self.assertIn('Keep these groups on this version', ' '.join(by_id['deploy-group']['actions']))
        self.assertIn('groups only, when no individual devices are selected', ' '.join(by_id['deploy-group']['actions']))
        self.assertIn('Applies only when no individual devices are selected.',
                      (SITE.parent / 'dapp/src/components/updates/NewUpdate.tsx').read_text())
        self.assertIn('must return and approve each next batch', by_id['staged-rollout']['summary'])
        self.assertIn('does not advance on its own', by_id['staged-rollout']['summary'])
        self.assertIn('closing the browser stops coordination', ' '.join(by_id['staged-rollout']['actions']))
        # Published lesson cards use the same sequence, including the moved policy.
        lessons = build.load_json(SITE / 'guide/lessons.json')['lessons']
        self.assertEqual([l['step'] for l in lessons], ids)

    def test_logo_download_preserves_transparency(self):
        for page in json.loads((SITE / "src" / "site.json").read_text())["pages"]:
            html = build.output_path(self.out, page["path"]).read_text()
            self.assertIn('href="/assets/suifleet-mark.png" download="SuiFleet-mark.png"', html)
        png = (self.out / "assets" / "suifleet-mark.png").read_bytes()
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(png[12:16], b"IHDR")
        self.assertEqual(png[25], 6, "Download must retain its RGBA alpha channel")
        self.assertEqual(png, (SITE / "src" / "assets" / "suifleet-mark.png").read_bytes())

    def test_broken_internal_link(self):
        self.edit("index.html", 'href="/guide/"', 'href="/missing/"')
        self.assertTrue(any("broken link /missing/" in e for e in self.errors()))

    def test_missing_anchor(self):
        self.edit("index.html", 'href="/security/"', 'href="/security/#nowhere"')
        self.assertTrue(any("missing anchor" in e for e in self.errors()))

    def test_no_scripts_or_trackers(self):
        self.edit("index.html", "</main>", '<script src="/assets/a.js"></script></main>')
        self.assertTrue(any("forbidden <script>" in e for e in self.errors()))

    def test_no_third_party_resources(self):
        self.edit("index.html", 'src="/assets/logo.svg"', 'src="https://github.com/pixel.png"')
        self.assertTrue(any("externally hosted resource" in e for e in self.errors()))

    def test_inline_handler(self):
        self.edit("index.html", '<a class="skip"', '<a onclick="x()" class="skip"')
        self.assertTrue(any("inline event handler" in e for e in self.errors()))

    def test_unlisted_host(self):
        self.edit("index.html", 'href="/guide/"', 'href="https://example.com/"')
        self.assertTrue(any("not in site.json external_hosts" in e for e in self.errors()))

    def test_repository_link_must_exist(self):
        self.edit("docs/index.html", "/blob/main/suifleet-edge/config.example.toml", "/blob/main/docs/NOT_A_DOC.md")
        self.assertTrue(any("repository path does not exist" in e for e in self.errors()))

    def test_build_refuses_missing_repository_path(self):
        with self.assertRaises(build.BuildError):
            build.expand("{{repo:docs/NOT_A_DOC.md}}", json.loads((SITE / "src" / "site.json").read_text()), "x")

    def test_build_refuses_unknown_token(self):
        with self.assertRaises(build.BuildError):
            build.expand("{{tracking_pixel}}", json.loads((SITE / "src" / "site.json").read_text()), "x")

    def test_build_refuses_to_replace_arbitrary_directory(self):
        other = self.temp / "other"
        other.mkdir()
        (other / "keep.txt").write_text("keep")
        with self.assertRaises(build.BuildError):
            build.build(other)
        self.assertTrue((other / "keep.txt").exists())

    def test_tampered_file_fails_sums(self):
        (self.out / "assets" / "style.css").write_text("body{}")
        self.assertTrue(any("SHA256SUMS does not match assets/style.css" in e for e in self.errors()))

    def test_guide_script_is_integrity_pinned_and_page_scoped(self):
        guide = (self.out / "guide/index.html").read_text()
        self.assertIn(f'integrity="{build.guide_integrity()}"', guide)
        self.assertIn(f"script-src '{build.guide_integrity()}'", guide)
        self.assertNotIn("script-src", (self.out / "index.html").read_text())
        self.edit("guide/index.html", f'src="{build.guide_script_url()}"', 'src="/assets/unreviewed.js"')
        self.assertTrue(any("forbidden <script>" in e for e in self.errors()))

    def test_guide_rejects_script_tampering_and_inline_content(self):
        self.edit("guide/index.html", " defer></script>", " defer>alert('bad')</script>")
        self.assertTrue(any("inline script content" in e for e in self.errors()))
        (self.out / "assets/guide.js").write_text("alert('bad')")
        rewrite_sums(self.out)
        self.assertTrue(any("does not match reviewed source" in e for e in self.errors()))

    def test_csp_meta_required(self):
        self.edit("pricing/index.html", "default-src 'none'", "default-src *")
        self.assertTrue(any("Content-Security-Policy" in e for e in self.errors()))

    def test_video_digest_and_required_videos(self):
        media = self.temp / "media"
        (media / "guide").mkdir(parents=True)
        video = b"\x1aE\xdf\xa3 not really webm"
        (media / "guide" / "sign-in.webm").write_bytes(video)
        manifest = {"schema_version": 1, "network": "testnet", "chain": "4c78adac", "console_commit": "0" * 40,
                    "recorded": "2026-10-27", "videos": [{"step": "sign-in", "file": "sign-in.webm", "console_commit": "1" * 40,
                                                          "file_sha256": hashlib.sha256(video).hexdigest(),
                                                          "width": 1280, "height": 800, "caption": "Signing in."}]}
        (media / "guide" / "videos.json").write_text(json.dumps(manifest))
        with mock.patch.object(build, "MEDIA", media), mock.patch.object(check, "SITE", self.temp):
            for name in ("src", "guide"):
                (self.temp / name).symlink_to(SITE / name)
            build.build(self.out)
            self.assertEqual(self.errors(), [])
            guide = (self.out / "guide" / "index.html").read_text()
            self.assertIn(f'<source src="/media/guide/sign-in.webm?v={hashlib.sha256(video).hexdigest()[:16]}" type="video/webm">', guide)
            self.assertIn('data-console-commit="' + '1' * 40 + '"', guide)
            missing = self.errors(require_videos=True)
            self.assertEqual(len(missing), len(json.loads((SITE / "guide" / "steps.json").read_text())["steps"]) + 2, missing)
            (self.out / "media" / "guide" / "sign-in.webm").write_bytes(b"swapped")
            rewrite_sums(self.out)
            self.assertTrue(any("does not match its recorded digest" in e for e in self.errors()))
            manifest["chain"] = "35834a8a"
            (media / "guide" / "videos.json").write_text(json.dumps(manifest))
            self.assertTrue(any("recorded on Sui testnet" in e for e in self.errors()))

    def test_served_paths_match_static_hosting(self):
        self.assertEqual(verify_served.served_path("index.html"), "/")
        self.assertEqual(verify_served.served_path("guide/index.html"), "/guide/")
        self.assertEqual(verify_served.served_path("assets/style.css"), "/assets/style.css")

    def test_served_header_fetch_failure_is_reported(self):
        # All file reads succeed; only the final header request fails.
        def fetch(url):
            if fetch.remaining == 0:
                raise OSError("connection closed")
            fetch.remaining -= 1
            name = url.removeprefix("https://suifleet.io/")
            path = self.out / name
            if path.is_dir():
                path /= "index.html"
            return path.read_bytes(), {}

        fetch.remaining = sum(
            line.split("  ", 1)[1] not in ("_headers", "404.html")
            for line in (self.out / "SHA256SUMS").read_text().splitlines()
        )
        output = io.StringIO()
        with mock.patch.object(sys, "argv", ["verify_served.py", str(self.out), "https://suifleet.io"]), \
                mock.patch.object(verify_served, "fetch", side_effect=fetch), \
                mock.patch.object(sys, "stdout", output):
            with self.assertRaisesRegex(SystemExit, "1 problem\\(s\\)"):
                verify_served.main()
        self.assertIn("ERROR: home page headers: fetch failed: connection closed", output.getvalue())


if __name__ == "__main__":
    unittest.main()
