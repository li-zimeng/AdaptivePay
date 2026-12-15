# AdaptivePay Research Dashboard

Run from the AdaptivePay repository root with Node.js 26:

    node frontend/server.ts

Open http://127.0.0.1:4317. The listener binds to loopback. Set PORT to change the port. There is no frontend install step. The server serves an HTML/CSS/JavaScript interface and two local APIs. The simulation API directly calls the existing audited TypeScript strategy, simulator, service environment and cost model. Requests are limited to 120 payments. Empty input is supported.

The dashboard is usable with external network access disabled. Deployment, Smoke Test, Pilot and Full Benchmark explorer links are optional, user-initiated navigation. No credentials are required. The server serves the allowlisted measured projection and named formal SVGs. Raw journals remain outside the HTTP routes. Provenance identifies the accepted dataset and E5 calibrated simulation separately. Base operator and exact total fees remain unavailable in the measured projection.

## Data and replay

- Overview loads formal counts and statistical aggregates from Step 8.1.
- Live Simulation generates one shared input for four unchanged strategies. The rendered timeline comes from actual simulator records. The queue line is depth after the arrivals and submissions at a timestamp. The decision table retains each pre-decision view independently. Deadline misses use the recorded deadline-exceeded milestone, or the failed receipt observation when it preceded expiration.
- Benchmarks uses Step 3 measured local gas and accepted public deployment, Smoke, Pilot and Full Benchmark records. Gas units, modeled execution fees, and public receipt provenance remain separate.
- Experiments filters formal E1 summary rows, including tuned baselines, and serves the ten approved SVG figures.

The Data sources dialog includes the formal algorithm and configuration fingerprints and SHA-256 hashes of the allowlisted inputs. The independent numeric audit reads finalized Step 8 simulator checkpoints and never reads Full testnet files. It verifies paired statistics, absolute macro means, wei-to-gwei conversion, unique identities, and the distinction between retained and calibration records.

## Verification

    node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
    node --test scheduler-tests/*.test.ts
    node node_modules/typescript/bin/tsc -p frontend/tsconfig.json
    node --test frontend/dashboard.test.ts
    # Restore the optional formal simulation archive before the checkpoint audit.
    python3 frontend/verify_data.py


See [reliability validation](../docs/RELIABILITY_VALIDATION.md) for the failure, duplicate, and unknown-outcome boundaries.
