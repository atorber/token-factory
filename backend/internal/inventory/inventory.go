package inventory

import (
	"context"
	"time"

	"token-factory/internal/domain"
)

// ============ R21 物理库存五类核算 (04-rules §R21) ============

// InventorySummary is the R21 projection of a factory's physical inventory at a
// moment. Five buckets partition the on-lease verified cards; pending-effective
// and expired-not-returned are listed separately; expired-still-occupied cards
// leave the on-lease count and enter the exception list.
type InventorySummary struct {
	FactoryID               string         `json:"factoryId"`
	At                      string         `json:"at"`
	OnLeaseCards            int            `json:"onLeaseCards"`            // 在租卡
	PendingEffectiveCards   int            `json:"pendingEffectiveCards"`   // 待生效
	ExpiredNotReturnedCards int            `json:"expiredNotReturnedCards"` // 到期未交还
	Buckets                 map[string]int `json:"buckets"`                 // 五类
	ExceptionCount          int            `json:"exceptionCount"`
	Exceptions              []Exception    `json:"exceptions"`
	CountDiscrepancy        bool           `json:"countDiscrepancy"` // 批次差額阻断
}

// Inventory computes the five R21 buckets for a factory at time `at` (zero time
// → service clock). Bucket order: occupied < unavailable_idle < available_unJoined
// < joined_unassigned < group_idle; the five sum to OnLeaseCards.
func (s *Service) Inventory(ctx context.Context, subject, factoryID string, at time.Time) (InventorySummary, error) {
	factoryID = resolveReadFactory(factoryID)
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: factoryID}); err != nil {
		return InventorySummary{}, ErrForbidden
	}
	if at.IsZero() {
		at = s.now()
	}
	sum := InventorySummary{
		FactoryID: factoryID, At: nowRFC3339(at),
		Buckets: map[string]int{
			BucketOccupied: 0, BucketUnavailableIdle: 0, BucketAvailableUnJoined: 0,
			BucketJoinedUnassigned: 0, BucketGroupIdle: 0,
		},
		Exceptions: []Exception{},
	}
	s.store.Read(func(st *State) {
		nodeByID := map[string]*Node{}
		for _, n := range st.Nodes {
			if factoryID != "" && n.FactoryID != factoryID {
				continue
			}
			nodeByID[n.ID] = n
		}
		cardCount := map[string]int{}
		for _, d := range st.Devices {
			if _, ok := nodeByID[d.NodeID]; ok {
				cardCount[d.NodeID]++
			}
		}
		for id, n := range nodeByID {
			cards := cardCount[id]
			l := latestLeaseForNode(st, id)
			leaseState, expired := leaseStateAt(l, at)
			if expired {
				// 到期仍占用：脱离在租，进入异常清单，禁止复用。
				sum.ExpiredNotReturnedCards += cards
				sum.Exceptions = append(sum.Exceptions, Exception{
					Kind: ExceptionExpiredOccupied, FactoryID: n.FactoryID, CenterID: n.CenterID,
					TargetID: n.ID, Detail: "到期仍占用，禁止复用", CreatedAt: nowRFC3339(at),
				})
				continue
			}
			if leaseState == LeasePendingAccept {
				sum.PendingEffectiveCards += cards
				continue
			}
			if leaseState == LeaseReturned {
				continue
			}
			// On-lease cards.
			sum.OnLeaseCards += cards
			occ := n.OccupiedCards
			if occ > cards {
				occ = cards
			}
			sum.Buckets[BucketOccupied] += occ
			idle := cards - occ
			if idle <= 0 {
				continue
			}
			if n.Isolated || n.Health == HealthFaulty || n.Takeover != takeoverManaged || n.LeaseStatus == LeaseDisputed {
				sum.Buckets[BucketUnavailableIdle] += idle
				continue
			}
			switch n.Membership {
			case MemberJoined:
				// 已入群：其中已分入资源组并空闲的部分记「组内空闲可部署」，
				// 其余记「已入群未分组」。
				gidle := n.GroupIdleCards
				if gidle < 0 {
					gidle = 0
				}
				if gidle > idle {
					gidle = idle
				}
				sum.Buckets[BucketGroupIdle] += gidle
				sum.Buckets[BucketJoinedUnassigned] += idle - gidle
			default:
				sum.Buckets[BucketAvailableUnJoined] += idle
			}
		}
		// Count discrepancy: any delivery pending(差额) blocks allocation.
		for _, d := range st.Deliveries {
			if d.Pending {
				sum.CountDiscrepancy = true
			}
		}
		for _, e := range st.Exceptions {
			if factoryID == "" || e.FactoryID == factoryID {
				sum.Exceptions = append(sum.Exceptions, *e)
			}
		}
		sum.ExceptionCount = len(sum.Exceptions)
	})
	return sum, nil
}

const takeoverManaged = "managed"

// latestLeaseForNode returns the newest lease for a node (by Start).
func latestLeaseForNode(st *State, nodeID string) *Lease {
	var best *Lease
	for _, l := range st.Leases {
		if l.NodeID != nodeID {
			continue
		}
		if best == nil || l.Start >= best.Start {
			best = l
		}
	}
	return best
}

// leaseStateAt classifies a lease as of time `at`, returning its state and
// whether it is expired-but-not-returned (到期未交还).
func leaseStateAt(l *Lease, at time.Time) (state string, expired bool) {
	if l == nil {
		return "", false
	}
	if l.Status == LeaseReturned {
		return LeaseReturned, false
	}
	// 有结束时间且已过 → 到期未交还（除非已退还）。
	if l.End != "" {
		if end, err := time.Parse(time.RFC3339, l.End); err == nil {
			if !end.After(at) {
				return LeaseExpiring, true
			}
		}
	}
	switch l.Status {
	case LeaseActive, LeaseReceived, LeaseReturning, LeaseExpiring, LeaseDisputed:
		return l.Status, false
	default:
		return LeasePendingAccept, false
	}
}

// NodeDetail assembles the card-position view with field-level authorization
// (机房地址/管理地址/租价/客户名 分别授权). Nil pointers mean the field is hidden.
type NodeDetail struct {
	Node           Node     `json:"node"`
	Devices        []Device `json:"devices"`
	Lease          *Lease   `json:"lease,omitempty"`
	Rack           *string  `json:"rack,omitempty"`           // 机房地址（字段级）
	ManagementAddr *string  `json:"managementAddr,omitempty"` // 管理地址（字段级）
	Rate           *string  `json:"rate,omitempty"`           // 租价（字段级）
	CustomerName   *string  `json:"customerName,omitempty"`   // 客户名（字段级）
}

// NodeDetail returns the node + its device list (卡位图), applying field-level
// grants for the sensitive columns. Fields the caller is not granted are omitted
// (nil) rather than returned.
func (s *Service) NodeDetail(ctx context.Context, subject, nodeID string) (NodeDetail, error) {
	n := s.peekNode(nodeID)
	if n == nil {
		return NodeDetail{}, errNotFound("节点不存在")
	}
	scope := domain.Scope{FactoryID: n.FactoryID}
	if err := s.authorize(subject, "inventory.read", scope); err != nil {
		return NodeDetail{}, ErrForbidden
	}
	var devices []Device
	var lease *Lease
	s.store.Read(func(st *State) {
		devices = []Device{}
		for _, d := range st.Devices {
			if d.NodeID == nodeID {
				devices = append(devices, *d)
			}
		}
		lease = latestLeaseForNode(st, nodeID)
	})
	detail := NodeDetail{Node: *n, Devices: devices, Lease: lease}
	// Field-level grants: only include the sensitive field when explicitly allowed.
	if s.fieldAllowed(subject, "inventory.read", scope, "rack") && n.Rack != "" {
		v := n.Rack
		detail.Rack = &v
	}
	if s.fieldAllowed(subject, "inventory.read", scope, "managementAddr") && n.ManagementAddr != "" {
		v := n.ManagementAddr
		detail.ManagementAddr = &v
	}
	if s.fieldAllowed(subject, "inventory.read", scope, "leaseRate") && lease != nil && lease.RateRef != "" {
		v := lease.RateRef
		detail.Rate = &v
	}
	if s.fieldAllowed(subject, "inventory.read", scope, "customerName") && n.CustomerRef != "" {
		v := n.CustomerRef
		detail.CustomerName = &v
	}
	return detail, nil
}

// fieldAllowed asks the authorizer whether a specific field is readable.
func (s *Service) fieldAllowed(subject, action string, scope domain.Scope, field string) bool {
	return s.authz.Authorize(subject, action, scope, []string{field}) == nil
}

// ============ 计划外替代机型 (V21-04 B) ============

// SubstituteInput is an unplanned substitute-machine report.
type SubstituteInput struct {
	DeliveryID     string `json:"deliveryId"`
	Machine        string `json:"machine"`
	Confirmed      bool   `json:"confirmed"`                // 计划员显式确认替代
	Certified      bool   `json:"certified"`                // 目标配方测试通过（机型认证）
	RecomputedDate string `json:"recomputedDate,omitempty"` // 兼容旧请求
	RecomputedCost string `json:"recomputedCost,omitempty"` // 兼容旧请求
	Reason         string `json:"reason"`
}

// SubstituteResult reports how a substitute machine was handled.
type SubstituteResult struct {
	DeliveryID      string `json:"deliveryId"`
	Machine         string `json:"machine"`
	Disposition     string `json:"disposition"` // not_confirmed|trial_only|certified_recomputed
	Replaced        bool   `json:"replaced"`
	TrialOnly       bool   `json:"trialOnly"`
	RecomputedDate  string `json:"recomputedDate,omitempty"`
	RecomputedCost  string `json:"recomputedCost,omitempty"`  // 元/月：批次总租价
	MonthlyCardRate string `json:"monthlyCardRate,omitempty"` // 元/卡/月
}

// HandleSubstitute applies the V21-04 B rule: an unconfirmed substitute is not
// replaced; a confirmed-but-uncertified one only enters the trial-rent group;
// once certified the delivery date and cost are recomputed.
func (s *Service) HandleSubstitute(ctx context.Context, op Operation, subject string, in SubstituteInput) (SubstituteResult, error) {
	var out SubstituteResult
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "demand.write", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		d := findDelivery(st, in.DeliveryID)
		if d == nil {
			return Result{}, errNotFound("交付批次不存在")
		}
		at := s.now()
		out = SubstituteResult{DeliveryID: d.ID, Machine: in.Machine}
		if !in.Confirmed {
			out.Disposition = "not_confirmed"
			return result(200, out)
		}
		if !in.Certified {
			out.Disposition = "trial_only"
			out.TrialOnly = true
			// 未认证机型仅进试租组；记录异常/提示，不产出生产可用。
			st.Exceptions = append(st.Exceptions, &Exception{
				ID: newID("exc"), Kind: ExceptionSubstitute, FactoryID: d.FactoryID, CenterID: d.CenterID,
				TargetID: d.ID, Detail: "未认证替代机型仅进试租组: " + in.Machine, CreatedAt: nowRFC3339(at), ActorID: subject,
			})
			s.appendChange(st, "delivery", d.ID, subject, in.Reason, "", d.Revision, d.Revision, at)
			return result(200, out)
		}
		before := *d
		evidence, err := s.recomputeSubstitute(ctx, before, in.Machine, at, &out)
		if err != nil {
			return Result{}, err
		}
		out.Disposition = "certified_recomputed"
		out.Replaced = true
		d.Machine = in.Machine
		d.Revision++
		d.UpdatedAt = nowRFC3339(at)
		d.ActorID = subject
		s.appendChange(st, "delivery", d.ID, subject, in.Reason, "", before.Revision, d.Revision, at)
		s.appendEvent(st, "SubstituteRecomputed", d.FactoryID, d.ID, d.Revision, map[string]any{
			"demandId": d.DemandID, "beforeMachine": before.Machine, "machine": d.Machine,
			"offerId": evidence.OfferID, "qaVersion": evidence.QAVersion,
			"earliestDelivery": out.RecomputedDate, "monthlyCardRate": out.MonthlyCardRate,
			"monthlyCost": out.RecomputedCost,
		}, at)
		return result(200, out)
	})
	if err != nil {
		return SubstituteResult{}, err
	}
	populate(res.Body, &out)
	return out, nil
}
