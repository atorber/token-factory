package inventory

import (
	"context"
	"time"
)

// ============ 租约续期与不重叠校验 (V21-20 B 相关) ============

// RenewLeaseInput renews a node lease into a new segment. Renewals keep the old
// segment untouched and must not overlap any other effective lease for the same
// physical node (half-open intervals [start, end)).
type RenewLeaseInput struct {
	NodeID   string `json:"nodeId"`
	NewStart string `json:"newStart"`
	NewEnd   string `json:"newEnd"`
	RateRef  string `json:"rateRef,omitempty"`
	Reason   string `json:"reason"`
}

// RenewLease appends a new lease segment for the node. The previous segment stays
// recorded (续租保留旧段). It rejects an overlapping window for the same physical
// node (有效归属不得重叠).
func (s *Service) RenewLease(ctx context.Context, op Operation, subject string, in RenewLeaseInput) (Lease, error) {
	var out Lease
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "node.accept", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		n := findNode(st, in.NodeID)
		if n == nil {
			return Result{}, errNotFound("节点不存在")
		}
		if in.NewStart == "" || in.NewEnd == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "续租起止时间必填")
		}
		if !rangeValid(in.NewStart, in.NewEnd) {
			return Result{}, errInvalid(CodeInvalidArgument, "续租起止时间无效")
		}
		for _, l := range st.Leases {
			if l.NodeID != in.NodeID || l.Status == LeaseReturned {
				continue
			}
			if intervalsOverlap(l.Start, l.End, in.NewStart, in.NewEnd) {
				return Result{}, errConflict(CodeDuplicate, "该物理节点有效归属不得重叠", map[string]any{
					"leaseId": l.ID, "start": l.Start, "end": l.End,
				})
			}
		}
		at := s.now()
		lease := &Lease{
			ID: newID("lease"), NodeID: in.NodeID, DeliveryID: n.DeliveryID, FactoryID: n.FactoryID,
			Start: in.NewStart, End: in.NewEnd, RateRef: in.RateRef,
			Status: LeaseActive, Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at),
		}
		st.Leases = append(st.Leases, lease)
		n.LeaseStatus = LeaseActive
		n.Revision++
		n.UpdatedAt = nowRFC3339(at)
		s.appendChange(st, "lease", lease.ID, subject, in.Reason, "", 0, 1, at)
		out = *lease
		return result(201, lease)
	})
	if err != nil {
		return Lease{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

func parseTS(s string) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func rangeValid(start, end string) bool {
	s, ok1 := parseTS(start)
	e, ok2 := parseTS(end)
	return ok1 && ok2 && e.After(s)
}

// intervalsOverlap reports whether two half-open [start,end) windows overlap.
// Empty/unparseable endpoints are treated as "unknown" (no strict overlap).
func intervalsOverlap(aStart, aEnd, bStart, bEnd string) bool {
	as, ok1 := parseTS(aStart)
	ae, ok2 := parseTS(aEnd)
	bs, ok3 := parseTS(bStart)
	be, ok4 := parseTS(bEnd)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return false
	}
	return as.Before(be) && bs.Before(ae)
}
