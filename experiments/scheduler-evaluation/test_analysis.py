import unittest

from analyze import estimates, macro, paired, quantile, scalar


class StatisticsTests(unittest.TestCase):
    def test_hand_checked_interval_and_percentile(self):
        result = estimates([1, 3])
        self.assertEqual(result["mean"], 2)
        self.assertAlmostEqual(result["sd"], 2 ** .5)
        self.assertEqual((result["lo"], result["hi"]), (1, 3))
        self.assertEqual(quantile(range(1, 21), .95), 19)
        self.assertIsNone(estimates([None])["mean"])

    def test_macro_weights_and_pairs_by_seed(self):
        rows = [{"seed": 20, "scalar": {"cost": 20}}, {"seed": 10, "scalar": {"cost": 5}},
                {"seed": 20, "scalar": {"cost": 10}}, {"seed": 10, "scalar": {"cost": 5}}]
        self.assertEqual(macro(rows)["cost"]["mean"], 10)
        costs = [{"scenario": {"name": "case"}, "seed": seed, "strategy": method,
                  "scalar": {"cost": fee, "miss": .25, "e2e_p95": 9}}
                 for seed, method, fee in [(1, "immediate", 10), (2, "dcab", 2),
                                            (2, "immediate", 4), (1, "dcab", 8)]]
        self.assertEqual(dict(paired(costs, "immediate")["case"])[2]["cost_reduction_fraction"], .5)
        self.assertEqual(dict(paired(costs, "immediate")["case"])[1]["cost_difference_gwei"], -2)
        with self.assertRaises(ValueError):
            macro(rows[:-1])

    def test_failure_is_in_cost_and_deadline_denominators(self):
        metrics = dict(totalRequests=3, successfulPayments=1, failedPayments=1, pendingPayments=1,
                       deadlineMissCount=2, deadlineMissRate=2/3, totalModeledExecutionFeeWei="3000000000", totalExecutionGas="3")
        for key in ("transactionCount", "averageBatchSize", "meanQueueWaitMs", "medianQueueWaitMs", "p95QueueWaitMs",
                    "meanEndToEndLatencyMs", "p95EndToEndLatencyMs", "meanCapacityWaitMs", "meanReceiptObservationDelayMs"):
            metrics[key] = 1
        result = scalar({"metrics": metrics, "medianLatencyMs": 1, "actions": {}, "estimator": {"traceCount": 0}})
        self.assertEqual(result["cost"], 1)
        self.assertEqual(result["cost_success"], 3)
        self.assertEqual(result["miss"], 2/3)
        self.assertEqual(result["on_time"], 1/3)


if __name__ == "__main__":
    unittest.main()
