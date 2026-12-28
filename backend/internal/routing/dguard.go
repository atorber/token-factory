package routing

// D-track 统一调度里程碑守卫 (R25; 06-delivery V21-17): 流式中断不拼接、批量成功行
// 不重复收费、跨集群重试不重置账户/限流/幂等键。These are tiny pure predicates so the
// D3 acceptance suite can assert the dispatch invariants without a live upstream.

// RetryAllowed reports whether another attempt is permitted: only when nothing
// was delivered to the client yet (PartialDelivered=false — 流式已交付内容禁止拼接
// 其他输出) and an attempt remains in the budget. attempt is 1-based.
//
// Cross-cluster retry reuses the same request ID (Idempotency-Key), so the
// account hold, rate-limit and idempotency key are never reset by a retry — the
// caller passes the original requestId to every attempt.
func RetryAllowed(partialDelivered bool, attempt, maxAttempts int) bool {
	return !partialDelivered && attempt > 0 && attempt < maxAttempts
}

// BatchRowReusable reports whether a batch row's prior result may be reused on a
// retry (成功行不重复生产/收费): only a succeeded row is reusable; failed/pending/
// running/skipped/cancelled rows must be re-run or skipped, never silently
// re-charged from a partial state.
func BatchRowReusable(status string) bool {
	return status == batchRowSucceeded
}

const batchRowSucceeded = "succeeded"
