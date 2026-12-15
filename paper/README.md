# AdaptivePay paper and reproduction guide

AdaptivePay.tex is the editable IEEE two-column source for AdaptivePay_Final.pdf, by Ming Kiu Ng (mn3939) and Zimeng Li (zl6655), NYU Tandon School of Engineering.

From the project root:

    python3 paper/build_evidence.py
    cd paper
    tectonic -X compile --keep-logs AdaptivePay.tex
    mv AdaptivePay.pdf AdaptivePay_Final.pdf

Tectonic must have access to its standard TeX resource bundle. The vector figure generator uses Python's standard library and the existing system Cairo library. It does not install dependencies or rerun simulations. Values and the six-policy table are generated into values.tex and results_table.tex. The script preserves the project results and verifies source hashes for the accepted testnet dataset and E5 calibration.

Evidence and verification:

- evidence_manifest.json maps material claims to source paths, exact numerical fields, measurement categories, configuration, units, statistical basis, pending status and SHA-256 hashes.
- references.bib separates peer-reviewed research, a preprint, and protocol/official sources. EIP-20 and EIP-4844 record their proposal years. Base and OP Stack documentation are living sources listed by access date.
- figures/ contains paper figures and supplemental E2 sensitivity, Base fee coverage and E5 calibration charts.
- docs/ONCHAIN_CALIBRATION.md documents full testnet acceptance, protocol evidence and E5 reproduction.

For layout inspection after compilation:

    pdfinfo AdaptivePay_Final.pdf
    pdftoppm -r 120 -png AdaptivePay_Final.pdf /tmp/adaptivepay-final

Historical baseline, original DCAB, and accepted evaluation files are inputs. Do not regenerate or overwrite them when building the final paper.

## Independent reproduction

Run the local benchmark and synthetic evaluation from a separate checkout with
the locked dependencies installed. These commands write results in that checkout.
They use no public testnet RPC. The paper build above reads existing evidence.

    npm run reproduce:local
    node experiments/run_scheduler_evaluation.ts full
    python3 experiments/scheduler-evaluation/analyze.py results/scheduler-evaluation/full

The local runner uses `experiments/local-gas.config.json` and deterministic
Keccak-derived addresses and IDs. For an isolated local repeat output, set
`ADAPTIVEPAY_BENCHMARK_OUTPUT` on `npm run benchmark:local` and compare using
`npm run analyze:local -- --compare <repeat-directory>`. The scheduler reads
`experiments/scheduler-evaluation.config.json`. E1 uses seeds 1–20 and calibration
uses seeds 101–105. The `full` argument above refers to the synthetic scheduler
matrix. The public-network comparison will use the separately accepted benchmark.

## Claim map

| Paper location | Manifest claim IDs |
|---|---|
| Abstract and E1 comparisons | E1-SCOPE, E1-PERFORMANCE |
| Contract semantics and validation | RELIABILITY |
| Audited deadline-priority example | DCAB-AUDIT |
| Local protocol and gas profile | LOCAL-GAS |
| Testnet protocol, smoke and pilot | FULL-MEASURED |
| Fixed comparator calibration and Base-calibrated E5 | CALIBRATION, E5-CALIBRATION |
| Sensitivity, ablation and parameter results | E2-SENSITIVITY, E3-ABLATION, E4-PARAMETERS |
