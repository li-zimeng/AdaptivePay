/** Interface only. A public adapter requires an accepted Full Benchmark. */
export type CalibrationNetwork = "hardhat" | "sepolia" | "baseSepolia";

export interface AcceptedReceiptObservation {
  readonly network: CalibrationNetwork;
  readonly measurement_source: "local_hardhat_receipt" | "public_testnet_receipt";
  readonly run_id: string;
  readonly transaction_hash: string;
  readonly logical_payment_count: number;
  readonly gas_used: string;
  readonly effective_gas_price_wei: string;
  readonly execution_fee_wei: string;
  readonly l1_data_fee_wei: string | null;
  readonly operator_fee_wei: string | null;
  readonly total_fee_wei: string | null;
  readonly receipt_observation_latency_ms: number | null;
}

export interface AcceptedCalibrationSource {
  readonly dataset_sha256: string;
  readonly acceptance_reference: string;
  observations(network: CalibrationNetwork): AsyncIterable<AcceptedReceiptObservation>;
}

/** Estimated components are kept outside the raw receipt record. */
export interface CalibrationFeeEstimate {
  readonly source: string;
  readonly network: CalibrationNetwork;
  readonly component: "execution" | "l1_data" | "operator";
  readonly estimated_wei: string;
}

export const publicCalibrationStatus = "pending Full Benchmark acceptance";
