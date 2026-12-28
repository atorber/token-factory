package routing

import "time"

// LineMetrics is the observable per-line scoring input (R4): all fields decimal
// strings; empty means 缺测 (the factor is excluded from the normalized score).
// cost/latency/queue are scored inversely (lower is better); cacheHit is scored
// directly (higher is better) and, when the cache prediction failed, the source
// is recorded in the returned CandidateScore.cacheEstimate.
type LineMetrics struct {
	Cost     string `json:"cost,omitempty"`
	Latency  string `json:"latency,omitempty"`
	Queue    string `json:"queue,omitempty"`
	CacheHit string `json:"cacheHit,omitempty"`
	// CacheMissSource records why the cache estimate was replaced by observable
	// load (R4 step 4: 缓存预测失效时使用可观测负载并记录估值来源).
	CacheMissSource string `json:"cacheMissSource,omitempty"`
}

// LineSupply is the T10 supply fact for one line: borrow eligibility and the
// reclaim facts guaranteed-request routing needs before switching candidates.
type LineSupply struct {
	LineID     string
	GroupID    string
	Shared     bool     // 允许共享
	Dedicated  bool     // 专属资源
	Healthy    bool     // 健康可受理
	Guaranteed bool     // 保障客户预留
	BorrowedBy []string // in-flight borrowing task/request ids
	// ReclaimableBy is the promised reclaim deadline; zero = cannot reclaim in time.
	ReclaimableBy time.Time
}

// SupplyView is the snapshot of line supply facts consulted by Route.
type SupplyView struct {
	Lines []LineSupply
}

func (v SupplyView) find(lineID string) (LineSupply, bool) {
	for _, l := range v.Lines {
		if l.LineID == lineID {
			return l, true
		}
	}
	return LineSupply{}, false
}

// canBorrow reports whether line may lend capacity to a borrowing task that
// promises to exit by needBy (T10): shared only, never dedicated, and it must be
// able to reclaim within the promised window — otherwise borrowing is rejected
// up front.
func canBorrow(l LineSupply, needBy time.Time) bool {
	if l.Dedicated {
		return false // 专属资源禁止借出
	}
	if !l.Shared {
		return false // 借用仅允许共享
	}
	if !l.Healthy {
		return false
	}
	if l.ReclaimableBy.IsZero() || l.ReclaimableBy.After(needBy) {
		return false // 无法在承诺回收时限内退出 → 事前禁止借用
	}
	return true
}

// Reclaim is one borrowed line that a guaranteed request must recover before
// switching candidates.
type Reclaim struct {
	LineID     string
	BorrowedBy []string
}

// reclaimPlan computes the recalls a guaranteed request needs before candidate
// switching (T10 保障请求先回收借用再切换候选). ok=false when some borrowed line
// cannot be recovered within validateBy — that is a履约告警, never silently
// skipped; the caller must record and refuse the switch.
func reclaimPlan(v SupplyView, validateBy time.Time) (reclaims []Reclaim, ok bool) {
	for _, l := range v.Lines {
		if len(l.BorrowedBy) == 0 {
			continue
		}
		if l.Dedicated || !l.Shared {
			continue // not lendable at all
		}
		if l.ReclaimableBy.IsZero() || l.ReclaimableBy.After(validateBy) {
			return nil, false // 回收验证时限内收不回
		}
		reclaims = append(reclaims, Reclaim{LineID: l.LineID, BorrowedBy: append([]string(nil), l.BorrowedBy...)})
	}
	return reclaims, true
}
