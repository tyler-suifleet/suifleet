# suifleet.io static site (SF-172)

Static product pages, a written console guide, an offline console screenshot,
proposed pricing, documentation entry, security/custody and contact/privacy.
The ten guide stages include testnet WebM/MP4 recordings, posters, complete written instructions and console-build provenance. The viewport-sized player shows one instruction at a time with local instruction arrows and Back/Next stage controls; long instructions are divided to fit without clipping or scroll panes. Changing stages pauses inactive videos. Stage and instruction links are kept in the URL fragment. Regeneration and spending controls are described
in [guide/RECORDING.md](guide/RECORDING.md).
Standard-library Python 3.10+; no install or network needed to build:

```sh
make test-site site-check
python3 site/build.py --out /tmp/suifleet-site
python3 site/check.py /tmp/suifleet-site
```

The build uses src/layout.html, src/site.json and src/pages/*.html. Guide text
comes from guide/steps.json. Output is sorted and timestamp-free with SHA256SUMS.
For an optional browser check, run `node site/tests/render.cjs` after building;
it uses the console’s installed Playwright and `CHROME_EXECUTABLE` if set, checks
every page at 375/390/1280px, and saves screenshots for visual review. It also
asserts that every page except Docs fits one viewport without vertical scrolling
at 1280×800 and 1440×900 (and at 375×667, except the pages it lists as allowed
to scroll on phones). Keep pages short: cut or link out rather than add sections.

CI builds twice, compares bytes, and checks internal links/fragments, repository
paths, allowed HTTPS link hosts, page metadata and checksums. External URLs are
not fetched: release review must follow those links. Stylesheet and guide-script URLs include content versions so browsers fetch updated assets. Only the guide’s integrity-pinned local navigation script is allowed, on the guide page alone. Its exact bytes are pinned in the page and response CSP; inline code/handlers, other scripts, embedded frames, forms and third-party HTML resources are rejected. There is no
analytics code or consent-dependent tracking. The host may keep access logs;
confirm its actual privacy terms before publishing the notice.

## Scope and shared interfaces

The user split issue #338 on 2026-10-27:

- SF-175 owns testnet screencasts; no videos are claimed recorded here. See
  [guide/RECORDING.md](guide/RECORDING.md) for the media contract and screenshot reproduction.
- SF-176 owns hosting, DNS, TLS and authorized production publication.
- The rendered docs site under site/docs serves the curated customer guides.
  Public Docs navigation uses the configured docs origin (docs.suifleet.io by default);
  /docs/ remains a topic directory with explicit technical-reference links.
  SF-275 verified the public docs root returned HTTP 200 with the documentation
  title on 2026-11-16; that read-only check does not verify every published page.
- SF-178 owns pricing generated from the canonical model. The present page is
  generated from the shared console price table and subscription policy, including
  Managed plan and entry offers. It mirrors the proposed terms in docs/BUSINESS_PLAN.md;
  see docs/business/PUBLIC_PRICING.md for regeneration. It is not a binding tariff.

Preserve build.py's standard-library renderer, src/layout.html token contract,
src/site.json and src/pages/pricing.html for the parallel docs/pricing workers.
Optional media manifests remain supported; `python3 site/check.py site/dist
--require-videos` is the additional SF-175 acceptance gate, not the SF-172 build.

## Hosting and DNS plan (proposal, not deployed)

Use conventional static hosting for the three origins, with no application
server. Select and verify the provider in SF-176; it must support custom domains,
managed TLS, redirects and the response headers in src/_headers. A host that
ignores that file needs equivalent explicit header configuration. The existing
Walrus Site console publication remains a separate verifiable distribution path;
this plan neither publishes it nor configures a custom-domain portal.

| Name | Artifact / behavior |
| --- | --- |
| suifleet.io | site/dist, apex alias/flattened CNAME as required by selected host |
| www.suifleet.io | CNAME plus permanent redirect to the apex |
| app.suifleet.io | dapp/out from a verified network deployment manifest |
| docs.suifleet.io | SF-177 static documentation artifact |

Verify registrar ownership, DNSSEC support, host targets, CAA issuers and issued
TLS certificates before configuring records. Do not guess provider DNS values.
Google/Enoki redirect configuration must match the console origin (see
WALLET_ONBOARDING.md). The planned hello@suifleet.io mailbox needs forwarding,
SPF/DMARC and a successful delivery test before being advertised live. Domain,
mailbox and provider ownership have not been established by this work.

The source's Launch app URL is the planned app origin. None of these links imply
that DNS, a mainnet service, paid subscriptions or production providers are live.

## Release and rollback

Live publication needs explicit user authorization recorded in the release issue;
SF-176 owns that release. Builds and PRs do not authorize publication.

1. Build the reviewed main revision, run the tests and checker, and retain the
   exact artifact and SHA256SUMS. Build the console separately with its verified
   deployment manifest; never include private keys or enrollment files.
2. Review all pages at desktop/mobile widths, follow external links, verify
   contact delivery and the preview/network/pricing/privacy claims. After
   SF-175, watch all recordings and verify their source revision and redaction.
3. Record authorization, revision, checksum digest, provider and DNS/TLS plan.
   Upload the reviewed artifact without a provider-side rebuild.
4. Configure the authorized domains and redirects, then run
   `python3 site/verify_served.py site/dist https://suifleet.io` to verify served
   bytes and required security headers. Record deployment ID and results.
5. Roll back by restoring the retained previous artifact/deployment and repeating
   served-byte/header checks. Record the rollback; do not edit hosted files.

No production publication, network transaction, video recording, real-wallet or
physical-device acceptance has been performed for this static-site work.

SF-176 selects Cloudflare Pages Direct Upload; see
[the hosting runbook](../docs/STATIC_HOSTING.md) for credentials/environment setup,
DNS/TLS change plan, release digests, preview/rollback gates and current blockers.
This provider selection does not establish any live hostname or preview acceptance.

The SF-176 workflow now builds marketing, the committed SF-177 docs builder and
an exact console source revision bound to the testnet deployment manifest. See
`site/prepare_hosted.py`, `site/collection.py` and the runbook for the artifact
contract. Offline fixture restoration is not real preview/rollback acceptance;
provider setup, real preview and recorded-wallet release acceptance remain unrun.

## Interactive guide checks

`node site/tests/guide_browser.cjs [build-directory] [screenshot-directory]` checks
all stages and all 67 written instructions at seven desktop, phone and landscape
sizes, including short windows. With no build argument it builds a disposable
site first. The normal `make test-guide-recording` target runs this alongside the
recording-helper checks. It verifies real recording playback, pausing on stage
changes, MP4 fallbacks, media-error UI, direct links, keyboard-ready native controls,
no external requests, no scrolling and no clipped instruction text.

The existing recordings are October 27 testnet console captures, with source
build and transaction provenance in `site/media/guide/videos.json`; they are not
new human-narrated recordings. The local preview must be refreshed from the full
site build, including `media/guide`, rather than a historical design snapshot.

The guide progressively enhances a readable static list of all nine stages. If
JavaScript is disabled or the guide script is blocked/missing, instructions remain
available in normal document flow (scrolling is allowed in this fallback). The
browser regression also checks these delivery failures and Tab/Enter navigation
at instruction/stage boundaries and completion. Interactive rendering remains
viewport-sized; Safari/Firefox interactive behavior is not claimed by the
Chromium regression.
