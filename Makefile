export UID := $(shell id -u)
export GID := $(shell id -g)

# Detect whether we are already inside the dev container.
# If so, run commands directly; otherwise shell out via docker compose exec.
ifdef INSIDE_DEV_CONTAINER
RUN :=
else
RUN := docker compose exec --user dev dev
endif

.PHONY: dev shell down build-contracts test-contracts publish-contracts \
        dapp-install dapp-dev dapp-build edge-build edge-test

dev:
	docker compose up -d --build dev

shell:
	docker compose exec --user dev dev bash

# Tear down containers AND remove volumes (fixes stale root-owned volume data).
down:
	docker compose down -v

build-contracts:
	$(RUN) sui move build --path contracts

test-contracts:
	$(RUN) sui move test --path contracts
	$(RUN) sui move test --path contracts/fleet_storage
	$(RUN) sui move test --path contracts/fleet_data --build-env testnet

# Spends gas: PUBLISH_ARGS="--expect-address 0x... [--dry-run]" (docs/DEPLOYMENT_MANIFEST.md).
publish-contracts:
	$(RUN) bash scripts/redeploy.sh $(PUBLISH_ARGS)

dapp-install:
	$(RUN) bash -c "cd dapp && pnpm install --frozen-lockfile"

dapp-dev:
	$(RUN) bash -c "fuser -k 3000/tcp 2>/dev/null; sleep 1; cd dapp && pnpm dev --hostname 0.0.0.0"

dapp-build:
	@if ls deployments/*/activating.json >/dev/null 2>&1; then \
		echo "deployments: an interrupted activation left $$(ls deployments/*/activating.json); run scripts/redeploy.sh --reconcile to finish it" >&2; exit 1; fi
	$(RUN) bash -c "cd dapp && pnpm build"

edge-build:
	$(RUN) bash -c "cd suifleet-edge && cargo build --locked --release"

# These tests share process-wide subreaper state and exercise real child,
# socket and readiness deadlines alongside fsync-heavy queue tests. Isolate
# them by default to avoid intra-suite contention consuming those deadlines.
# Keep an explicit override for intentional parallel stress runs.
EDGE_TEST_THREADS ?= 1
edge-test:
	$(RUN) bash -c "cd suifleet-edge && cargo test --locked -- --test-threads=$(EDGE_TEST_THREADS) && cargo test --locked --features pkcs11 -- --test-threads=$(EDGE_TEST_THREADS)"

.PHONY: test-ota test-component dapp-typecheck build-walrus-codec test-native-seal

build-walrus-codec:
	$(RUN) node scripts/build_walrus_codec.cjs

test-native-seal:
	$(RUN) bash -c 'fixture=$$(mktemp); trap "rm -f \"$$fixture\"" EXIT; cargo run --locked --quiet --manifest-path suifleet-edge/Cargo.toml --example seal_encrypt_vector > "$$fixture" && node scripts/test_native_seal.cjs "$$fixture"'


# The daemon speaks gRPC; the simulator is served through the test-only shim
# example (suifleet-edge/examples/grpc_sim_shim.rs).
OTA_TEST_JOBS ?= 3
test-ota:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) node scripts/test_quilt_fixture_signer.cjs suifleet-edge/target/debug/examples/sign_quilt_fixture
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_ota_suites.py
	$(RUN) python3 scripts/run_ota_suites.py --jobs $(OTA_TEST_JOBS)

.PHONY: test-opaque
test-opaque:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_opaque_sdk.py
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_opaque_ota.py --binary suifleet-edge/target/debug/suifleet --shim suifleet-edge/target/debug/examples/grpc_sim_shim
	python3 scripts/test_opaque_ota.py --binary suifleet-edge/target/debug/suifleet --shim suifleet-edge/target/debug/examples/grpc_sim_shim --stream-retention
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_opaque_ota.py --binary suifleet-edge/target/debug/suifleet --shim suifleet-edge/target/debug/examples/grpc_sim_shim
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_opaque_ota.py --binary suifleet-edge/target/debug/suifleet --shim suifleet-edge/target/debug/examples/grpc_sim_shim --stream-retention
endif

# Fleet service configuration, root only in a disposable network-none container
# for real SO_PEERCRED principals (no host credentials or public network).
.PHONY: test-services
test-services:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_services.py
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_services.py
endif

# Supervised components under the shipped systemd units on real systemd and
# cgroup v2 (SF-014): a disposable privileged container with systemd as PID 1.
# Runs on the host (needs Docker), not inside the dev container.
.PHONY: test-supervisor-systemd test-daemon-update-systemd test-key-isolation-systemd
# Daemon self-update under the shipped unit on real systemd (SF-026); host, needs Docker.
test-daemon-update-systemd:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_daemon_update_systemd.py --evidence "$${SUIFLEET_EVIDENCE:-daemon-update-systemd-evidence.json}"

# Device-key isolation under the shipped units on real systemd (SF-053); host, needs Docker.
test-key-isolation-systemd:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_key_isolation_systemd.py --evidence "$${SUIFLEET_EVIDENCE:-key-isolation-systemd-evidence.json}"

.PHONY: test-supervisor-systemd
test-supervisor-systemd:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_supervisor_systemd.py --evidence "$${SUIFLEET_EVIDENCE:-supervisor-systemd-evidence.json}"

# SF-030 harmless test component: fixture tests (system shell, plus busybox when
# installed), then the real daemon applying it through suifleet-test-updater.
test-component:
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_test_component.py'
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_component_ota.py

# SF-120 offline Yocto packaging checks: image inspection parsing, codec license
# collection/artifact pins and Node/codec/daemon recipe consistency. No BitBake.
.PHONY: test-yocto-packaging
test-yocto-packaging:
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/check_yocto_profiles.py
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_inspect_pi_image.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_yocto_runtime_packaging.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_yocto_layer_export.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_yocto_series.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_yocto_core_fixes.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_layer_sources.py'

dapp-typecheck:
	$(RUN) node scripts/test_subscription_card.cjs
	$(RUN) node scripts/test_subscription_checkout.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_billing_progress_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_funding_planner_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_open_in_wallet_browser.cjs
	$(MAKE) test-testnet
	$(MAKE) test-manifest
	$(RUN) bash -c "cd dapp && pnpm typecheck"

.PHONY: check check-interfaces generate-interfaces test-protocol-live test-interfaces toolchain-versions ci tracking-plan test-tracking

# Compare full reviewed ABI/layouts and generated clients with compiled contracts.
check-interfaces:
	$(RUN) python3 scripts/check_package_size.py
	$(RUN) python3 -m unittest discover -s scripts/tests -p 'test_check_package_size.py'
	$(RUN) node scripts/test_subscription_manifest.cjs
	$(RUN) python3 scripts/check_contract_interfaces.py
	$(RUN) python3 scripts/generate_interfaces.py --check
	$(RUN) python3 scripts/test_generated_interfaces.py
	$(RUN) node scripts/test_protocol.cjs
	$(RUN) node scripts/test_component_catalog.cjs
	$(RUN) node scripts/test_deployment_control.cjs
	$(RUN) node scripts/test_recurring_window.cjs
	$(RUN) node scripts/test_rollout.cjs
	$(RUN) node scripts/test_receipt_shards.cjs
	$(RUN) node scripts/test_browser_receipt_cleanup.cjs
	$(RUN) node scripts/test_inbox.cjs

generate-interfaces:
	$(RUN) python3 scripts/generate_interfaces.py

# Disposable localnet only; run inside a container with no public-network access.
test-protocol-live:
	$(RUN) python3 scripts/test_protocol_localnet.py

# SF-127: 1000 receipts, real compatible upgrade and bounded storage/cleanup.
.PHONY: test-receipt-shards-localnet
test-receipt-shards-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --receipt-shards
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	$(RUN) cargo build --locked --manifest-path suifleet-indexer/Cargo.toml
	$(RUN) python3 scripts/test_protocol_localnet.py --receipt-clients
	$(RUN) python3 scripts/test_protocol_localnet.py --receipt-security

.PHONY: test-managed-receipt-shards-localnet
test-managed-receipt-shards-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	$(RUN) cargo build --locked --manifest-path suifleet-indexer/Cargo.toml
	$(RUN) python3 scripts/test_protocol_localnet.py --managed-receipt-shards

.PHONY: test-handover-upgrade-localnet
test-handover-upgrade-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --handover-upgrade

# SF-083 on a disposable localnet (network none): budget upgrade over existing
# objects, real on-chain draw refusals, version gate and real daemon draws.
.PHONY: test-budget-localnet
test-budget-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) python3 scripts/test_protocol_localnet.py --budget-upgrade

# SF-130 on a disposable localnet (network none): settings added by upgrade to
# an existing budget, owner-only changes and events, refusals, daemon/dApp reads.
.PHONY: test-settings-localnet
test-settings-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) python3 scripts/test_protocol_localnet.py --settings-upgrade

.PHONY: test-catalog-live
test-catalog-live:
	$(RUN) python3 scripts/test_catalog_localnet.py

# Independent media decode, protocol-emulator and process-recovery suite.
.PHONY: test-video
test-video:
	bash scripts/test_kvs_video.sh

# SF-028 Greengrass compatibility matrix and reference-model fixtures, and the
# SF-037 translator executing the recipe/managed-dependency fixtures
# (docs/GREENGRASS_COMPATIBILITY.md). Offline; needs the dApp dependencies.
.PHONY: test-compat
test-compat:
	$(RUN) python3 scripts/greengrass_compat.py
	$(RUN) python3 scripts/greengrass_roadmap.py
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_greengrass_roadmap.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_greengrass_compat.py'
	$(RUN) node scripts/test_greengrass_compat.cjs

# Exact wheel hashes are reviewed in interfaces/compat/ml/runtime-lock.json.
# Only download needs network; inference tests use the verified local cache.
.PHONY: test-ml
test-ml:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) python3 scripts/ml_component.py download --platform linux-x86_64-cp310 --wheels .ci-cache/ml-wheels
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_ml_components.py --wheels .ci-cache/ml-wheels -v
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_ml_ota.py --wheels .ci-cache/ml-wheels

# Industrial collector (SF-070). Only industrial-deps uses the network: it
# unpacks the hash-pinned cryptography wheels needed by OPC UA Basic256Sha256.
INDUSTRIAL_RUNTIME ?= .ci-cache/industrial-runtime
.PHONY: industrial-deps test-industrial test-industrial-daemon
industrial-deps:
	$(RUN) python3 scripts/industrial/deps.py --dest $(INDUSTRIAL_RUNTIME)

test-industrial: industrial-deps
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=$(INDUSTRIAL_RUNTIME)/site python3 scripts/test_industrial.py -v

# The built collector as a separate component UID against the real daemon:
# root only inside a disposable, network-isolated container.
test-industrial-daemon: industrial-deps
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_industrial_daemon.py $(INDUSTRIAL_RUNTIME)/site $(INDUSTRIAL_EVIDENCE)
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_industrial_daemon.py $(INDUSTRIAL_RUNTIME)/site $(INDUSTRIAL_EVIDENCE)
endif

# Offline regression tests for the drift gate itself (synthetic summaries).
test-interfaces:
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_check_contract_interfaces.py'
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_generate_interfaces.py'

toolchain-versions:
	@$(RUN) bash -c 'echo "sui: $$(sui --version)"; echo "rustc: $$(rustc --version)"; \
		echo "cargo: $$(cargo --version)"; echo "node: $$(node --version)"; echo "pnpm: $$(pnpm --version)"; \
		echo "python3: $$(python3 --version 2>&1)"'

# CI entry point (run inside the dev image): each step's output is kept under
# ci-logs/ for failure diagnostics. No step publishes, spends gas or uses secrets.
ci: SHELL := /bin/bash
CI_STEPS := test-fleet-reporting test-guide-recording test-data-metering test-retention test-fleet-settings test-deploy-component-browser test-customer-fleets test-transaction-feedback test-prospects indexer-test test-testnet test-publish test-contracts test-interfaces check-interfaces test-sdk-node test-compat test-ml test-industrial edge-test test-ota test-component test-yocto-packaging test-edge-acceptance dapp-typecheck dapp-build test-hydration
ci:
	@mkdir -p ci-logs
	@$(MAKE) --no-print-directory toolchain-versions | tee ci-logs/toolchain-versions.txt
	@set -o pipefail; for step in dapp-install $(CI_STEPS); do \
		echo "::group::$$step"; \
		$(MAKE) --no-print-directory $$step 2>&1 | tee ci-logs/$$step.log || { echo "::endgroup::"; echo "::error::$$step failed (see ci-logs/$$step.log)"; exit 1; }; \
		echo "::endgroup::"; \
	done
	git diff --check

# Sequential recipe: cross-layer checks must not race over shared build artifacts.
check:
	$(MAKE) test-customer-fleets
	$(MAKE) test-prospects
	$(MAKE) indexer-test
	$(MAKE) test-manifest
	$(MAKE) test-publish
	$(MAKE) test-contracts
	$(MAKE) test-interfaces
	$(MAKE) check-interfaces
	$(MAKE) test-compat
	$(MAKE) test-ml
	$(MAKE) test-industrial
	$(MAKE) edge-test
	$(MAKE) test-ota
	$(MAKE) test-component
	$(MAKE) test-yocto-packaging
	$(MAKE) test-edge-acceptance
	$(MAKE) dapp-typecheck
	$(MAKE) dapp-build
	git diff --check

# Offline: publisher metadata parsing, verification and failure handling, and
# the SF-154 release planner with its publication admission gate.
.PHONY: test-publish
test-publish:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_publish.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_release_plan.py'

# Signed releases (docs/RELEASES.md). These run on the host with Docker, not
# in the dev container: the release builder is its own pinned image.
.PHONY: release-image release-artifacts release-verify
RELEASE_IMAGE ?= suifleet-release:local
RELEASE_OUT ?= dist
# aarch64-unknown-linux-gnu or i686-unknown-linux-gnu (32-bit x86, docs/LINUX_X86.md).
RELEASE_TARGET ?= aarch64-unknown-linux-gnu

release-image:
	docker build -f docker/release.Dockerfile --build-arg USER_UID=$(UID) --build-arg USER_GID=$(GID) -t $(RELEASE_IMAGE) docker/

# Builds the committed HEAD twice and fails unless the bundles are identical.
release-artifacts: release-image
	python3 scripts/release.py build --out $(RELEASE_OUT) --image $(RELEASE_IMAGE) --target $(RELEASE_TARGET) --reproduce

# 32-bit Linux x86 (SF-076, docs/LINUX_X86.md), on the host with Docker: an
# i686 cross build in the release image, then the real-daemon simulator suites
# in a 32-bit i386 userland. LINUX_X86_BUNDLE=dir also checks a 32-bit release
# bundle (make release-artifacts RELEASE_TARGET=i686-unknown-linux-gnu).
.PHONY: linux-x86-image test-linux-x86
LINUX_X86_IMAGE ?= suifleet-linux-x86:local
linux-x86-image:
	docker build -f docker/linux-x86.Dockerfile --build-arg USER_UID=$(UID) --build-arg USER_GID=$(GID) -t $(LINUX_X86_IMAGE) docker/

test-linux-x86: release-image linux-x86-image
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_linux_x86.py --release-image $(RELEASE_IMAGE) --runner-image $(LINUX_X86_IMAGE) \
		$(if $(LINUX_X86_BUNDLE),--bundle $(LINUX_X86_BUNDLE)) $(if $(LINUX_X86_EVIDENCE),--evidence $(LINUX_X86_EVIDENCE))

# x86 catalog manifests across a real base-to-current package upgrade, on a
# disposable network-none localnet (host, needs Docker and a warm Move cache).
.PHONY: test-x86-catalog-localnet
X86_CATALOG_BASE ?= origin/main
test-x86-catalog-localnet:
	rm -rf .x86-catalog-base && mkdir .x86-catalog-base && git archive $(X86_CATALOG_BASE) contracts | tar -x -C .x86-catalog-base
	docker run --rm --network none -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace \
		-v "$${SUIFLEET_MOVE_CACHE:-$(notdir $(CURDIR))_move-cache}:/home/dev/.move" "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" \
		python3 scripts/test_x86_catalog_localnet.py --base-contracts .x86-catalog-base/contracts; \
		status=$$?; rm -rf .x86-catalog-base; exit $$status

# make release-verify BUNDLE=dist TRUST=release/trust.toml
release-verify:
	$(RUN) bash -c "cd suifleet-edge && cargo run --locked --quiet --bin suifleet -- --verify-release ../$(BUNDLE) ../$(TRUST)"

tracking-plan:
	python3 scripts/bootstrap_tracking.py

test-tracking:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_tracking.py'

# suifleet.io landing site (SF-172, site/README.md): standard-library Python, so
# these run on the host as well as in the dev image. No step publishes anything.
.PHONY: site-build site-check test-site
site-build:
	python3 site/build.py --out site/dist

site-check: site-build
	python3 site/check.py site/dist

test-site:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s site/tests -v

.PHONY: test-guide-recording
test-guide-recording:
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node site/tests/recording_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node site/tests/guide_browser.cjs

# Offline: disk audit and cleanup safety (docs/DISK_CLEANUP.md); temp dirs only.
.PHONY: test-disk-cleanup
test-disk-cleanup:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_disk_cleanup.py'

.PHONY: test-manifest test-manifest-live
test-manifest:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_deployment_manifest.py'
	$(RUN) node scripts/test_deployment_manifest.cjs
	$(RUN) node scripts/test_treasury.cjs
	$(RUN) node scripts/test_wallet_manifest.cjs
	$(RUN) node scripts/test_onboarding.cjs
	$(RUN) node scripts/test_device_client_links.cjs
	$(RUN) node scripts/test_fleet_budget.cjs
	$(RUN) node scripts/test_fleet_settings.cjs
	$(RUN) node scripts/test_budget_enrollment.cjs
	$(RUN) node scripts/test_fleet_settings_cost.cjs
	$(RUN) node scripts/test_deployment_receipts.cjs
	$(RUN) node scripts/test_frontend_queries.cjs
	$(RUN) node scripts/test_incremental_history.cjs
	$(RUN) node scripts/test_dashboard_requests.cjs
	$(RUN) node scripts/test_read_cache.cjs
	$(RUN) node scripts/test_device_history.cjs
	$(RUN) node scripts/test_target_groups.cjs
	$(RUN) node scripts/test_desired_state.cjs
	$(RUN) node scripts/test_seal_frontend.cjs
	$(RUN) node scripts/test_upload_progress.cjs
	$(RUN) node scripts/test_walrus_publishers.cjs
	$(RUN) node scripts/test_release_storage.cjs
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_live_release_storage.py
	$(RUN) node scripts/test_telemetry.cjs
	$(RUN) node scripts/test_fleet_ops.cjs
	$(RUN) node scripts/test_group_batch.cjs
	$(RUN) node scripts/test_fleet_data.cjs
	$(RUN) node scripts/test_fleet_bulk.cjs
	$(RUN) node scripts/test_data_browser.cjs
	$(RUN) node scripts/test_data_list.cjs
	$(RUN) node scripts/test_data_browser_browser.cjs
	$(RUN) node scripts/test_compact_archives.cjs
	$(RUN) node scripts/test_archive_quilt.cjs
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/check_archive_envelope.py
	$(RUN) node scripts/measure_quilt_geometry.cjs --check
	$(RUN) node scripts/test_fleet_recovery.cjs
	$(RUN) node scripts/test_storage_reclaim.cjs
	$(RUN) node scripts/test_storage_reclaim_panel.cjs
	$(RUN) node scripts/test_storage_errors.cjs
	$(RUN) node scripts/test_storage_receipt.cjs
	$(RUN) node scripts/test_stream_retention.cjs
	$(RUN) node scripts/test_stream_retention_panel.cjs
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_live_fleet_reclaim.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_fleet_recovery.py'
	$(RUN) node scripts/test_pilot_load.cjs
	$(RUN) node scripts/test_alerts.cjs
	$(RUN) node scripts/test_chain_alerts.cjs
	$(RUN) node scripts/test_dashboard_views.cjs
	$(RUN) node scripts/test_rollout_audit.cjs
	$(RUN) node scripts/test_rollout_form.cjs
	$(RUN) node scripts/test_rollout_builder_browser.cjs
	$(RUN) node scripts/test_dashboard_stats.cjs
	$(RUN) node scripts/test_shadow_documents.cjs
	$(RUN) node scripts/test_fleet_relay.cjs
	$(RUN) node scripts/test_walrus_node_writes.cjs
	$(RUN) node scripts/test_walrus_site_protocol.cjs
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_walrus_site.py'
	$(RUN) node scripts/test_enrollment_frontend.cjs
	$(RUN) node scripts/test_pending_rows.cjs
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_claims.py'

test-manifest-live:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) python3 scripts/test_manifest_upgrades.py

# SF-013 desired state on a disposable localnet (start it first): main's
# contracts upgraded in place, then reconciliation judged by on-chain receipts.
.PHONY: test-desired-state-localnet
test-desired-state-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_desired_state_localnet.py

# Optional customer-hosted reference integration, not a product runtime.
# Product chain CLI: node scripts/suifleet_ops.cjs (docs/SERVERLESS_PRODUCT.md).
.PHONY: indexer-build indexer-test test-indexer-localnet
indexer-build:
	$(RUN) cargo build --locked --manifest-path suifleet-indexer/Cargo.toml

indexer-test:
	$(RUN) cargo test --locked --manifest-path suifleet-indexer/Cargo.toml

# Against a disposable localnet (start it first): API vs chain, restart,
# auth, signed CLI bulk operation, chain-binding refusal and load.
test-indexer-localnet: indexer-build
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_indexer_localnet.py

# SF-006 publisher against a disposable localnet (start it first): refusals, dry
# run, fresh publish, upgrade, incompatible upgrade; both clients verify.
.PHONY: test-publish-localnet
test-publish-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_publish_localnet.py

# SF-154 release rehearsal against a disposable localnet (start it first):
# plan, refusals, publish and compatible upgrade under plans, old-package attacks.
.PHONY: test-release-rehearsal-localnet
test-release-rehearsal-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_release_rehearsal_localnet.py $(REHEARSAL_ARGS)

# SF-021 on a disposable localnet (start it first): claim enrollment, delegated
# deployer roles and a SoftHSM2 PKCS#11 signer (needs softhsm2 + opensc).
.PHONY: test-enrollment-localnet
test-enrollment-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts --features pkcs11
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_enrollment_localnet.py

# SF-100 bulk enrollment (host, needs Docker, a warm Move cache and dapp deps):
# chain limits/authority through the dApp builders and the real Enrollment and
# Devices pages in headless Chromium, on a disposable network-none localnet.
.PHONY: test-bulk-enrollment-localnet
test-bulk-enrollment-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	docker run --rm --network none -v "$(CURDIR):/workspace" -w /workspace \
		-v "$${SUIFLEET_MOVE_CACHE:-$(notdir $(CURDIR))_move-cache}:/home/dev/.move" "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" \
		bash -c 'SUI_CONFIG_DIR=/tmp/sui-config sui start --with-faucet --force-regenesis >/tmp/node.log 2>&1 & \
		for i in $$(seq 180); do curl -s -o /dev/null http://127.0.0.1:9123 && curl -s -o /dev/null http://127.0.0.1:9000 && break; sleep 1; done; \
		CHROME_EXECUTABLE=/opt/chrome-headless-shell/chrome-headless-shell node scripts/test_bulk_enrollment_localnet.cjs \
		$(if $(SUIFLEET_EVIDENCE),--evidence $(SUIFLEET_EVIDENCE))'

# SF-304 Ansible examples (host, needs Docker and a warm Move cache): pinned
# ansible-core against disposable systemd hosts over SSH and a network-none
# localnet; install/enroll/upgrade/restart, check mode and idempotence.
.PHONY: test-ansible
test-ansible:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_ansible_*.py'
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bin suifleet --example chain_facts
	python3 scripts/test_ansible.py --move-volume "$${SUIFLEET_MOVE_CACHE:-$(notdir $(CURDIR))_move-cache}" \
		--dev-image "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" \
		$(if $(SUIFLEET_EVIDENCE),--evidence $(SUIFLEET_EVIDENCE))

# Live gate (spends testnet gas; docs/TESTNET.md): base contracts published,
# upgraded in place to this tree, real daemon, on-chain receipts.
# SUIFLEET_WALRUS=testnet stores recipes/artifacts in real Walrus testnet.
#   make live-gate-package-upgrade SUIFLEET_WALLET=~/.config/suifleet/testnet/agent/client.yaml
# SF-083 on public testnet (docs/FLEET_BUDGET.md): hold network:suifleet-testnet and pass
# its token in SUIFLEET_TESTNET_LOCK_TOKEN; install the pinned Walrus SDK privately first.
.PHONY: test-budget-testnet
test-budget-testnet:
	@test -n "$(SUIFLEET_WALLET)" || { echo "set SUIFLEET_WALLET to the dedicated agent wallet's client.yaml"; exit 1; }
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_fleet_budget.py --wallet "$(SUIFLEET_WALLET)" \
		$(if $(WALRUS_SDK),--walrus-sdk "$(WALRUS_SDK)") --evidence "$${SUIFLEET_EVIDENCE:-sf083-testnet-evidence.json}"

.PHONY: live-gate-package-upgrade live-gate-upgrade-security live-gate-wallet
live-gate-package-upgrade:
	@test -n "$(SUIFLEET_WALLET)" || { echo "set SUIFLEET_WALLET to a funded wallet's client.yaml"; exit 1; }
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_package_upgrade.py --wallet "$(SUIFLEET_WALLET)" \
		--network "$${SUIFLEET_NETWORK:-testnet}" $(if $(BASE_REF),--base-ref "$(BASE_REF)") \
		$(if $(SUIFLEET_STATE),--state "$(SUIFLEET_STATE)") $(if $(SUIFLEET_WALRUS),--walrus "$(SUIFLEET_WALRUS)") \
		--evidence "$${SUIFLEET_EVIDENCE:-live-evidence.json}"

# Old-package/legacy-object attacks across a real upgrade. The package pair is
# cached by contract content (~0.05 SUI reused; FRESH=1 republishes, ~0.22 SUI).
live-gate-upgrade-security:
	@test -n "$(SUIFLEET_WALLET)" || { echo "set SUIFLEET_WALLET to a funded wallet's client.yaml"; exit 1; }
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_upgrade_security.py --wallet "$(SUIFLEET_WALLET)" \
		--network "$${SUIFLEET_NETWORK:-testnet}" $(if $(SUIFLEET_STATE),--state "$(SUIFLEET_STATE)") $(if $(FRESH),--fresh) \
		--evidence "$${SUIFLEET_EVIDENCE:-live-security-evidence.json}"

# The dApp in headless Chromium against testnet (needs dapp deps and Playwright
# Chromium; reuses the package-upgrade fixture, so run that gate first).
live-gate-wallet:
	@test -n "$(SUIFLEET_WALLET)" || { echo "set SUIFLEET_WALLET to a funded wallet's client.yaml"; exit 1; }
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_wallet_gate.py --wallet "$(SUIFLEET_WALLET)" \
		$(if $(SUIFLEET_STATE),--state "$(SUIFLEET_STATE)") --evidence "$${SUIFLEET_EVIDENCE:-live-wallet-evidence.json}"

# Real daemon over gRPC against a disposable localnet (start it first, as for
# test-manifest-live): direct/group/failure/offline/cursor-migration paths.
.PHONY: test-daemon-localnet
test-daemon-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_daemon_localnet.py

# SF-022 confidential delivery against a disposable localnet (start it first):
# dapp encryption, test Seal key servers, signing-service sessions, daemon apply.
.PHONY: test-seal-localnet
test-seal-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example seal_key_server
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_seal_localnet.py

# Live gate (spends testnet gas; docs/CONFIDENTIAL_DELIVERY.md): Seal delivery with
# Mysten's testnet key servers on this head's package-upgrade fixture.
#   make live-seal-delivery SUIFLEET_WALLET=~/.config/suifleet/testnet/agent/client.yaml
.PHONY: live-seal-delivery
live-seal-delivery:
	@test -n "$(SUIFLEET_WALLET)" || { echo "set SUIFLEET_WALLET to a funded wallet's client.yaml"; exit 1; }
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_seal_delivery.py --wallet "$(SUIFLEET_WALLET)" \
		$(if $(SUIFLEET_STATE),--state "$(SUIFLEET_STATE)") --evidence "$${SUIFLEET_EVIDENCE:-live-seal-evidence.json}"

.PHONY: test-testnet
test-testnet:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts -p 'test_live_subscription_card.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_abort_site.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_live_security_delay.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_upgrade_security_localnet.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_live_passkey.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_rollout_audit_acceptance.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_testnet*.py'
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_live_common.py'
	$(RUN) node scripts/test_testnet_cache.cjs
	$(RUN) node scripts/test_testnet_receipt_effects.cjs

.PHONY: test-deployment-control-localnet
test-deployment-control-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) python3 scripts/test_deployment_control_localnet.py

# Real daemon, component UIDs and Eclipse Mosquitto; host Docker, host network.
.PHONY: test-messaging
test-messaging:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	python3 scripts/test_messaging.py --image "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}"

# AWS IoT Core connection (SF-061): the real daemon against Mosquitto with mutual
# TLS and an AWS-shaped endpoint, in network-none containers. Runs on the host
# (needs Docker); pass AWS_IOT_EVIDENCE="--evidence FILE" for a receipt.
.PHONY: test-aws-iot
test-aws-iot:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	python3 scripts/test_aws_iot.py --image "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" $(AWS_IOT_EVIDENCE)

# SF-125 device inboxes, group heads and member index on a disposable localnet
# (start it first; network-none): main's contracts upgraded in place, the real
# daemon through a pruning gRPC proxy, judged by on-chain receipts.
.PHONY: test-inbox-localnet
test-inbox-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example grpc_prune_proxy
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_inbox_localnet.py

# Start a disposable indexed loopback node/faucet first; network-none Docker only.
.PHONY: test-rollout-localnet
test-rollout-localnet:
	$(RUN) python3 scripts/test_rollout_localnet.py

# SF-065 wallet-to-edge acceptance harness for SF-031 (docs/EDGE_ACCEPTANCE.md).
# Offline: profiles, matrix, locks, SSH pinning, fake-fleet runs with the real updater.
.PHONY: test-edge-acceptance test-edge-acceptance-localnet edge-acceptance
test-edge-acceptance:
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_edge_acceptance.py'

# The harness end to end on a disposable localnet (start it first).
test-edge-acceptance-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --example chain_facts
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_edge_acceptance_localnet.py

# An operator run on the host (needs sui, ssh and ticket on PATH):
#   make edge-acceptance PROFILE=p.json EVIDENCE=e.json [HARDWARE=1] LOCK_ARGS="--agent A --model M --session S"
edge-acceptance:
	@test -n "$(PROFILE)" && test -n "$(EVIDENCE)" || { echo "set PROFILE and EVIDENCE (docs/EDGE_ACCEPTANCE.md)"; exit 1; }
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/edge_acceptance.py run --profile "$(PROFILE)" --evidence "$(EVIDENCE)" \
		$(if $(HARDWARE),--hardware) $(LOCK_ARGS)

# LAN client devices (SF-035): real daemon, Mosquitto and two TLS clients on an
# internal Docker network without an Internet route; host Docker.
.PHONY: test-client-devices
test-client-devices:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	python3 scripts/test_client_devices.py --image "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" $(CLIENT_DEVICES_EVIDENCE)

# Streams (SF-034): real daemon, component UIDs and a verifying export
# receiver; root only inside a disposable, network-isolated container.
.PHONY: test-streams
test-streams:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_streams.py $(STREAMS_EVIDENCE)
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_streams.py $(STREAMS_EVIDENCE)
endif

# Device shadows (SF-033): real daemon, component UIDs and a verifying
# reference cloud shadow service; root only inside a disposable,
# network-isolated container.
.PHONY: test-shadows
test-shadows:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_shadows.py $(SHADOWS_EVIDENCE)
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_shadows.py $(SHADOWS_EVIDENCE)
endif

# Service health in telemetry and alerts (SF-085): the real daemon fills a
# queue, loses its MQTT broker and fails an export; the real indexer derives
# the alerts from its signed reports. Root only inside a disposable,
# network-isolated container (component UIDs).
.PHONY: test-service-health
test-service-health:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) cargo build --locked --manifest-path suifleet-indexer/Cargo.toml
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_service_health.py $(SERVICE_HEALTH_EVIDENCE)
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_service_health.py $(SERVICE_HEALTH_EVIDENCE)
endif

# Root only inside a disposable, network-isolated container: real SO_PEERCRED UIDs.
.PHONY: test-ipc
test-ipc:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_ipc.py
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_ipc.py
endif

# SF-302 TypeScript/Node component SDK: locked toolchain, strict build, offline
# unit/interface tests and the packed tarball (SHA-256 printed for provenance).
# The tarball is packed from a mode-normalized staging copy so checkout
# permissions and umask do not change its SHA-256.
SDK_NODE_PACKAGE := sdk/typescript/suifleet-component-ipc-1.0.0.tgz
.PHONY: sdk-node test-sdk-node test-ipc-node
sdk-node:
	$(RUN) bash scripts/pack_sdk_node.sh

test-sdk-node: sdk-node
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_ipc_interface.py
	$(RUN) bash -c "cd sdk/typescript && node --version && node --test test/client.test.mjs"

# The packed SDK and its unmodified examples against the real daemon as distinct
# Unix peer UIDs; root only inside a disposable, network-isolated container.
test-ipc-node: sdk-node
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_ipc_node.py --package $(SDK_NODE_PACKAGE)
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_ipc_node.py --package $(SDK_NODE_PACKAGE)
endif

# CloudWatch Logs (SF-060) with the daemon and the adapter under separate UIDs;
# root only inside a disposable, network-isolated container.
.PHONY: test-cloudwatch-logs-uids
test-cloudwatch-logs-uids:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
ifdef INSIDE_DEV_CONTAINER
	python3 scripts/test_cloudwatch_logs.py --distinct-uids
else
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" python3 scripts/test_cloudwatch_logs.py --distinct-uids
endif

# SF-057: online public SDK preparation, then network-none actual adapter/mTLS tests.
.PHONY: test-aws-credentials
test-aws-credentials:
	bash scripts/test_aws_credentials.sh

# SF-059: actual metrics transport, persistence and peer authorization, offline.
.PHONY: test-cloudwatch-metrics
test-cloudwatch-metrics:
	bash scripts/test_cloudwatch_metrics.sh

# SF-303: pinned real Prometheus/OpenTelemetry Collector binaries, then the real
# daemon, console and monitoring adapter end to end, network-none.
.PHONY: test-edge-monitoring
test-edge-monitoring:
	bash scripts/test_edge_monitoring.sh

# SF-058: actual durable daemon IPC + unmodified SDK against local AWS API emulators.
.PHONY: test-stream-export
test-stream-export:
	bash scripts/test_stream_export.sh

# SDK wheels are prepared by test-aws-credentials (or the command in FIREHOSE.md).
# All service/IPC traffic stays in a disposable offline container.
.PHONY: test-firehose
test-firehose:
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 \
	  -e PYTHONPATH=/workspace/.ci-cache/aws-python \
	  -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:?set pinned dev image}" \
	  sh -ec 'python3 -m unittest discover -s scripts/tests -p test_firehose_export.py -v; python3 scripts/test_streams.py --firehose'

# SF-071: signed SiteWise API emulator + real durable IPC/restart evidence.
.PHONY: test-sitewise
test-sitewise:
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 \
	  -e PYTHONPATH=/workspace/.ci-cache/aws-python \
	  -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:?set pinned dev image}" \
	  sh -ec 'python3 -m unittest discover -s scripts/tests -p test_sitewise_export.py -v; python3 scripts/test_streams.py --sitewise'

# SF-078: SDK wheels prepared as for test-firehose. Actual daemon pub/sub and
# signed SNS SDK requests to a local emulator, in a disposable offline container.
.PHONY: test-sns
test-sns:
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 \
	  -e PYTHONPATH=/workspace/.ci-cache/aws-python \
	  -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:?set pinned dev image}" \
	  sh -ec 'python3 -m unittest discover -s scripts/tests -p test_sns_publish.py -v; python3 scripts/test_sns.py'

# SF-069 function manager (docs/LAMBDA.md): real function processes against a
# local IPC endpoint, then the real daemon with distinct component UIDs. Needs
# the debug daemon/shim build; offline, disposable root container.
.PHONY: test-lambda
test-lambda:
	docker run --rm --network none --user 0:0 -e PYTHONDONTWRITEBYTECODE=1 \
	  -v "$(CURDIR):/workspace" -w /workspace "$${SUIFLEET_DEV_IMAGE:?set pinned dev image}" \
	  sh -ec 'python3 -m unittest discover -s scripts/tests -p test_lambda_manager.py -v; python3 scripts/test_lambda.py $(LAMBDA_EVIDENCE)'

# SF-063: native optional proxy package and real systemd/process/TLS forwarding.
# Host Docker only; the privileged test container has no external network.
.PHONY: package-tunneling test-tunneling
package-tunneling:
	python3 scripts/package_tunneling.py --output "$${TUNNEL_PACKAGE:-/tmp/suifleet-tunnel.tar.gz}"

test-tunneling:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_tunneling_process_scan.py
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins
	$(MAKE) package-tunneling
	python3 scripts/test_tunneling.py --package "$${TUNNEL_PACKAGE:-/tmp/suifleet-tunnel.tar.gz}" $(TUNNEL_EVIDENCE)

# SF-062: real Linux metrics and shared TLS IoT adapter, no live AWS resources.
.PHONY: test-device-defender
test-device-defender:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	python3 scripts/test_device_defender.py --image "$${SUIFLEET_DEV_IMAGE:-$$(docker compose images -q dev)}" $(DEVICE_DEFENDER_EVIDENCE)

# Offline manufacturer research consistency and validation failure paths.
.PHONY: test-prospects
test-prospects:
	python3 scripts/check_manufacturer_prospects.py
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_manufacturer_prospects.py

.PHONY: test-fleet-data-upgrade-localnet
test-fleet-data-upgrade-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --fleet-data-upgrade

# SF-129 reclaim lifecycle on a disposable network-none chain: base objects,
# in-place core/data upgrades, expiry, prune/burn/retire and measured rebates.
.PHONY: test-reclaim-localnet test-stream-retention-localnet
test-stream-retention-localnet:
	$(RUN) env SF141_RETENTION=1 python3 scripts/test_reclaim_localnet.py

test-reclaim-localnet:
	$(RUN) python3 scripts/test_reclaim_localnet.py

# SF-091 integrated recovery drill on isolated infrastructure: restore/rollback,
# browser outage/loss/export, real-daemon recovery and SF-092 payment failure
# scenarios, recorded with durations (docs/FLEET_RECOVERY.md). Offline.
.PHONY: test-fleet-recovery-drill
test-fleet-recovery-drill:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --bins --examples
	$(RUN) python3 scripts/fleet_recovery_drill.py --receipt "$${SUIFLEET_RECOVERY_RECEIPT:-/tmp/sf091-recovery-drill.json}"

# Read-only public-Testnet confirmation from a clean operator state: restore,
# discovery, health and ciphertext availability; with SUIFLEET_WALLET, owner
# policy decryption by a signed Seal session. No transaction or gas.
.PHONY: live-fleet-recovery
live-fleet-recovery:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml --example sign_seal_session
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 scripts/live_fleet_recovery.py $(if $(SUIFLEET_WALLET),--wallet "$(SUIFLEET_WALLET)") --evidence "$${SUIFLEET_RECOVERY_EVIDENCE:-/tmp/sf091-testnet-recovery.json}"

.PHONY: test-retention
test-retention:
	$(RUN) python3 -m unittest discover -s scripts/tests -p 'test_retention*.py' -v
	$(RUN) node scripts/test_retention.cjs

# SF-131: estimator, price table, settings costs and deposit, and the Fleet settings page in a real browser.
.PHONY: test-fleet-settings
test-fleet-settings:
	$(RUN) node scripts/test_fleet_budget.cjs
	$(RUN) node scripts/test_fleet_settings.cjs
	$(RUN) node scripts/test_fleet_settings_cost.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_fleet_settings_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_organization_security_browser.cjs

# Deploy component page in a real browser: upload progress/retry, duplicate clicks
# and same-file re-selection after validation alerts (SF-194).
.PHONY: test-deploy-component-browser
test-deploy-component-browser:
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_upload_browser.cjs

# Run inside a disposable network-none dev container with Git history and warm Move cache.
.PHONY: test-retention-upgrade
test-retention-upgrade:
	$(RUN) python3 scripts/test_protocol_localnet.py --retention-upgrade

.PHONY: test-device-retention-upgrade
test-device-retention-upgrade:
	$(RUN) python3 scripts/test_protocol_localnet.py --device-retention-upgrade

# SF-090 offline crypto/consumer load experiment; receipts stay outside checkout.
PILOT_EVIDENCE_DIR ?= /tmp/suifleet-pilot
.PHONY: pilot-fixtures
pilot-fixtures:
	$(RUN) mkdir -p "$(PILOT_EVIDENCE_DIR)"
	$(RUN) node scripts/test_pilot_load.cjs
	$(RUN) node scripts/pilot_load.cjs docs/validation/sf090/workload.json "$(PILOT_EVIDENCE_DIR)/fixtures.json"

.PHONY: pilot-browser pilot-localnet pilot-public-read
pilot-browser:
	$(RUN) mkdir -p "$(PILOT_EVIDENCE_DIR)"
	$(RUN) node scripts/test_pilot_browser.cjs "$(PILOT_EVIDENCE_DIR)/browser.json"

pilot-localnet:
	$(RUN) mkdir -p "$(PILOT_EVIDENCE_DIR)"
	$(RUN) env SF090_CHAIN_RECEIPT="$(PILOT_EVIDENCE_DIR)/chain.json" python3 scripts/pilot_localnet.py

pilot-public-read:
	$(RUN) mkdir -p "$(PILOT_EVIDENCE_DIR)"
	$(RUN) node scripts/pilot_public_read.cjs "$(PILOT_EVIDENCE_DIR)/public-read.json"

# SF-128: real populated-object v1/v2 upgrades and 10->10000 protected blob gas.
# Run only in a disposable --network none container (same as retention-upgrade).
.PHONY: test-retention-scale-upgrade
test-retention-scale-upgrade:
	$(RUN) python3 scripts/test_protocol_localnet.py --retention-scale-upgrade

# SF-132: use a disposable network-none container with the pinned network CLI.
.PHONY: test-budget-enrollment-localnet
test-budget-enrollment-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --budget-enrollment

# SF-277: transaction outcome stages and customer guidance, handover review
# before approval, devices duplicate guard and enrollment credential warnings
# and lost-file recovery in a real browser (fixture chain/wallet only).
.PHONY: test-transaction-feedback
test-transaction-feedback:
	$(RUN) node scripts/test_tx_feedback.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_administration_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_devices_pending_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_enrollment_feedback_browser.cjs

# SF136: offline discovery/transaction checks and actual React/Chromium isolation.
.PHONY: test-customer-fleets test-customer-upgrade-localnet
test-customer-fleets:
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_subscription_card_browser.cjs
	$(RUN) node scripts/test_customer_entitlements.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_customer_entitlements_browser.cjs
	$(RUN) node scripts/test_customer_fleets.cjs
	$(RUN) node scripts/test_security_policy.cjs
	$(RUN) node scripts/test_passkey_factor.cjs
	$(RUN) node scripts/test_passkey_fixture.cjs
	$(RUN) node scripts/test_passkey_payment.cjs
	$(RUN) node scripts/test_security_delay.cjs
	$(RUN) node scripts/test_second_person.cjs
	$(RUN) node scripts/test_multisig_admin.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_multisig_admin_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_customer_fleets_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/live_wallet_browser.cjs --smoke

# Run in a disposable network-none container with Git history and warm Move cache.
test-customer-upgrade-localnet:
	$(RUN) cargo build --locked --manifest-path suifleet-edge/Cargo.toml
	$(RUN) python3 scripts/test_protocol_localnet.py --customer-upgrade
# SF-171: run in a disposable network-none container with Git history and warm Move cache.
.PHONY: test-group-batch-localnet
test-group-batch-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --group-batch
.PHONY: test-data-metering
test-data-metering:
	$(RUN) node scripts/test_data_metering.cjs

# SF164 populated-rollout compatible upgrade; disposable loopback chain only.
.PHONY: test-rollout-audit-localnet
test-rollout-audit-localnet:
	$(RUN) python3 -c 'import sys; sys.path.insert(0,"scripts"); from test_protocol_localnet import main; main("scripts/test_rollout_audit_upgrade.cjs")'

# Validate the actual export with a fixture wallet and blocked external I/O.
.PHONY: test-hydration
test-hydration:
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_hydration.cjs
	$(RUN) bash -c 'set -a; source profiles/seal-testnet/frontend.env; set +a; cd dapp && pnpm build'
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_hydration.cjs

# SF-181: existing-object compatible upgrade on an isolated disposable chain.
.PHONY: test-subscription-localnet
test-subscription-localnet:
	$(RUN) python3 scripts/test_protocol_localnet.py --subscription-upgrade

# SF-247 authenticated per-fleet reporting setup and browser interaction tests.
.PHONY: test-fleet-reporting
test-fleet-reporting:
	$(RUN) env PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p 'test_live*reporting.py'
	$(RUN) node scripts/test_fleet_reporting.cjs
	$(RUN) node scripts/test_evaluation_report_signer.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_fleet_reporting_browser.cjs
	$(RUN) env CHROME_EXECUTABLE=$${CHROME_EXECUTABLE:-/opt/chrome-headless-shell/chrome-headless-shell} node scripts/test_fleet_reporting_unset_browser.cjs
