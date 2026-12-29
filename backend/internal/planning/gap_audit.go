package planning

import (
	"net/http"
	"sort"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// ============ 保障缺口审计与保供动作 (V21-13/14/15/19/20 E 侧) ============
//
// 故障/资格禁用/租约到期/退租时，台账读面把被封锁供给的可售标为不可售（C 已扣为 0，
// 见 ledger_read.go 与 supply.go 的 eligibility 扣减），但已确认合同锁定 L 保留
// （不误释放），台账派生 gap=max(L−C,0)。本文件把该缺口逐合同展开为「可迁移/不可
// 迁移」分类并派生保供动作（回收批量 reclaim / 迁移 migrate / 扩容 expand / 重测
// retest），供 V21-19「预览阻断不安全操作 / 紧急封锁保留保障与风险」与 V21-20「退租
// 回执待核对期间不复用」的 E 侧读面。全部派生自 CapacityLedger + 当前供给，不新增存
// 储（§3.3 唯一真源：读面派生），不触碰 C/D 模块与 metering/billing/costing。

// gapContract 是处于风险中的一条合同锁定（某条供给的已确认锁定）。
type gapContract struct {
	ContractID    string `json:"contractId"`
	ServiceItemID string `json:"serviceItemId"`
	ReservationID string `json:"reservationId"`
	LockedIn      int64  `json:"lockedInputTps"`
	LockedOut     int64  `json:"lockedOutputTps"`
	// Migratable 表示该锁定可迁移到另一条合格供给且不超出其 C（R24 允许迁移口径）。
	Migratable   bool   `json:"migratable"`
	TargetSupply string `json:"targetSupply,omitempty"` // 可迁移时的目标供给
}

// protectionAction 是派生的保供动作。
type protectionAction struct {
	Kind   string `json:"kind"` // reclaim|migrate|expand|retest
	Supply string `json:"supply,omitempty"`
	Detail string `json:"detail"`
}

// gapPoint 是一条供给在某个时窗上的保障缺口与逐合同展开。
type gapPoint struct {
	LineID       string             `json:"lineId"`
	WindowStart  string             `json:"windowStart"`
	WindowEnd    string             `json:"windowEnd"`
	CommittedIn  int64              `json:"committedInputTps"`
	CommittedOut int64              `json:"committedOutputTps"`
	LockedIn     int64              `json:"lockedInputTps"`
	LockedOut    int64              `json:"lockedOutputTps"`
	GapIn        int64              `json:"gapInputTps"`
	GapOut       int64              `json:"gapOutputTps"`
	Contracts    []gapContract      `json:"contracts"`
	Actions      []protectionAction `json:"actions"`
}

// gapAudit 是单时窗的保障缺口审计（可迁移/不可迁移另列 + 保供动作）。
type gapAudit struct {
	WindowStart string     `json:"windowStart"`
	WindowEnd   string     `json:"windowEnd"`
	GapIn       int64      `json:"gapInputTps"`
	GapOut      int64      `json:"gapOutputTps"`
	BySupply    []gapPoint `json:"bySupply"`
}

// computeGapAudit derives the guarantee-gap audit for one [ws,we) window. It walks
// the ledgers of that exact window, keeps only those whose committed C has been
// deducted below the retained lock (gap > 0), and expands each into the contracts
// at risk and the protection actions (migratable → migrate; non-migratable →
// reclaim/expand/retest). lineFilter narrows to one supply (empty = all).
func (s *Service) computeGapAudit(st *domain.M2State, m1 domain.M1State, ws, we, lineFilter string) gapAudit {
	audit := gapAudit{WindowStart: ws, WindowEnd: we, BySupply: []gapPoint{}}
	byLine := map[string]*gapPoint{}
	keys := []string{}
	for i := range st.CapacityLedgers {
		l := st.CapacityLedgers[i]
		if l.WindowStart != ws || l.WindowEnd != we {
			continue
		}
		if lineFilter != "" && l.LineID != lineFilter {
			continue
		}
		p := s.ledgerPointOf(st, m1, l)
		if p.GapInputTps <= 0 && p.GapOutputTps <= 0 {
			continue
		}
		byLine[l.LineID] = &gapPoint{
			LineID: l.LineID, WindowStart: l.WindowStart, WindowEnd: l.WindowEnd,
			CommittedIn: p.CommittedInputTps, CommittedOut: p.CommittedOutputTps,
			LockedIn: p.LockedInputTps, LockedOut: p.LockedOutputTps,
			GapIn: p.GapInputTps, GapOut: p.GapOutputTps,
			Contracts: []gapContract{}, Actions: []protectionAction{},
		}
		keys = append(keys, l.LineID)
	}
	sort.Strings(keys)
	for _, line := range keys {
		gp := byLine[line]
		gp.Contracts = s.gapContractsOnLine(st, m1, line, ws, we)
		for _, c := range gp.Contracts {
			if c.Migratable {
				gp.Actions = append(gp.Actions, protectionAction{Kind: "migrate", Supply: c.TargetSupply,
					Detail: "迁移保障 " + c.ContractID + "/" + c.ServiceItemID + " 到合格供给 " + c.TargetSupply})
				continue
			}
			if !hasAction(gp.Actions, "reclaim", line) {
				gp.Actions = append(gp.Actions, protectionAction{Kind: "reclaim", Supply: line,
					Detail: "回收借用/批量负载，优先腾挪给保障流量"})
			}
			if !hasAction(gp.Actions, "expand", line) {
				gp.Actions = append(gp.Actions, protectionAction{Kind: "expand", Supply: line,
					Detail: "扩容或新增合格供给覆盖不可迁移缺口"})
			}
			if !hasAction(gp.Actions, "retest", line) {
				gp.Actions = append(gp.Actions, protectionAction{Kind: "retest", Supply: line,
					Detail: "重新认证/重测恢复供给资格与证据"})
			}
		}
		audit.GapIn += gp.GapIn
		audit.GapOut += gp.GapOut
		audit.BySupply = append(audit.BySupply, *gp)
	}
	return audit
}

// gapContractsOnLine returns the confirmed contract locks sitting on one supply
// over one exact window, each classified migratable via migratableTarget. It is
// independent of whether a gap currently exists, so V21-19's pre-operation impact
// preview reuses it verbatim.
func (s *Service) gapContractsOnLine(st *domain.M2State, m1 domain.M1State, lineID, ws, we string) []gapContract {
	type agg struct {
		contractID, serviceItemID, reservationID string
		in, out                                  int64
	}
	byRes := map[string]*agg{}
	var order []string
	for i := range st.Reservations {
		r := &st.Reservations[i]
		if r.Status == reservationReleased {
			continue
		}
		if r.WindowStart != ws || r.WindowEnd != we {
			continue
		}
		for _, sid := range r.SliceIDs {
			for j := range st.CapacitySlices {
				sl := &st.CapacitySlices[j]
				if sl.ID != sid || sl.LineID != lineID {
					continue
				}
				if sl.State != sliceLocked && sl.State != sliceGuaranteed {
					continue
				}
				a := byRes[r.ID]
				if a == nil {
					a = &agg{contractID: r.ContractID, serviceItemID: r.ServiceItemID, reservationID: r.ID}
					byRes[r.ID] = a
					order = append(order, r.ID)
				}
				a.in += sl.InputTps
				a.out += sl.OutputTps
			}
		}
	}
	sort.Strings(order)
	out := make([]gapContract, 0, len(order))
	for _, id := range order {
		a := byRes[id]
		target, mig := s.migratableTarget(st, m1, lineID, ws, we, a.in, a.out)
		out = append(out, gapContract{
			ContractID: a.contractID, ServiceItemID: a.serviceItemID, ReservationID: a.reservationID,
			LockedIn: a.in, LockedOut: a.out, Migratable: mig, TargetSupply: target,
		})
	}
	return out
}

// migratableTarget finds another eligible supply in the same window that can absorb
// (in,out) within its cumulative joint feasible set and committed C. A flow that no
// other supply can hold is non-migratable (不可迁移：须扩容/重测/回收借用).
func (s *Service) migratableTarget(st *domain.M2State, m1 domain.M1State, fromLine, ws, we string, in, out int64) (string, bool) {
	ids := make([]string, 0, len(m1.Lines))
	for _, ln := range m1.Lines {
		ids = append(ids, ln.ID)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if id == fromLine {
			continue
		}
		ln, ok := findLine(m1, id)
		if !ok || !lineServing(ln.Status) {
			continue
		}
		sup := s.deriveWriteSupply(st, m1, id, ws, we)
		if !sup.window.Eligible || sup.window.Feasible == nil || sup.blocked {
			continue
		}
		w := withPendingOccupancy(sup.window, st, id, ws, we, nil, "")
		if w.CanLock(v21.LockRequest{Version: w.Version, InputTps: in, OutputTps: out}).OK {
			return id, true
		}
	}
	return "", false
}

// hasAction reports whether an action of the same kind and supply is already listed.
func hasAction(acts []protectionAction, kind, supply string) bool {
	for _, a := range acts {
		if a.Kind == kind && a.Supply == supply {
			return true
		}
	}
	return false
}

// retirementImpact is the V21-19 pre-operation impact preview: draining/retiring/
// upgrading a supply over a window is unsafe (blocked) when it still holds active
// locks; an emergency cordon preserves the guarantee (no lock release) and lists the
// at-risk contracts with their migratable/non-migratable classification and protection
// actions.
type retirementImpact struct {
	LineID      string             `json:"lineId"`
	Operation   string             `json:"operation"`
	WindowStart string             `json:"windowStart"`
	WindowEnd   string             `json:"windowEnd"`
	Safe        bool               `json:"safe"`    // 无误锁：可安全执行
	Blocked     bool               `json:"blocked"` // 有有效锁定：不安全，阻断
	AtRiskIn    int64              `json:"atRiskInputTps"`
	AtRiskOut   int64              `json:"atRiskOutputTps"`
	Contracts   []gapContract      `json:"contracts"`
	Actions     []protectionAction `json:"actions"`
	Note        string             `json:"note,omitempty"`
}

// previewRetirementImpact computes the V21-19 impact preview from current locks
// (before any operation), independent of whether a gap exists yet.
func (s *Service) previewRetirementImpact(st *domain.M2State, m1 domain.M1State, lineID, ws, we, op string) retirementImpact {
	out := retirementImpact{
		LineID: lineID, Operation: op, WindowStart: ws, WindowEnd: we,
		Contracts: []gapContract{}, Actions: []protectionAction{},
	}
	locks := s.gapContractsOnLine(st, m1, lineID, ws, we)
	for _, c := range locks {
		out.AtRiskIn += c.LockedIn
		out.AtRiskOut += c.LockedOut
		if c.Migratable {
			out.Actions = append(out.Actions, protectionAction{Kind: "migrate", Supply: c.TargetSupply,
				Detail: "迁移保障 " + c.ContractID + "/" + c.ServiceItemID + " 到合格供给 " + c.TargetSupply})
			continue
		}
		if !hasAction(out.Actions, "reclaim", lineID) {
			out.Actions = append(out.Actions, protectionAction{Kind: "reclaim", Supply: lineID,
				Detail: "回收借用/批量负载，优先腾挪给保障流量"})
		}
		if !hasAction(out.Actions, "expand", lineID) {
			out.Actions = append(out.Actions, protectionAction{Kind: "expand", Supply: lineID,
				Detail: "扩容或新增合格供给覆盖不可迁移缺口"})
		}
		if !hasAction(out.Actions, "retest", lineID) {
			out.Actions = append(out.Actions, protectionAction{Kind: "retest", Supply: lineID,
				Detail: "重新认证/重测恢复供给资格与证据"})
		}
	}
	out.Contracts = locks
	out.Blocked = len(locks) > 0
	out.Safe = len(locks) == 0
	if out.Safe {
		out.Note = "该供给当前无有效锁定，可安全执行 " + op
	} else {
		out.Note = "该供给仍持有有效保障锁定：紧急封锁保留保障（不释放锁定），按可迁移/不可迁移评估风险"
	}
	return out
}

// ---- HTTP ----

// handleGapAudit answers GET /api/v2/capacity/gaps (V21-14/15/19/20 E 侧保供缺口审计).
func (s *Service) handleGapAudit(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	ws, we := r.URL.Query().Get("windowStart"), r.URL.Query().Get("windowEnd")
	if ws == "" || we == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "windowStart、windowEnd 必填", newTrace(), false, nil)
		return
	}
	lineID := r.URL.Query().Get("lineId")
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	m1 = s.readM1()
	writeJSON(w, http.StatusOK, s.computeGapAudit(&m2, m1, ws, we, lineID))
}

// handleGapPreview answers POST /api/v2/capacity/gaps/preview (V21-19 影响预览：预览阻断
// 不安全操作；只读，不写状态，不要求 Idempotency-Key).
func (s *Service) handleGapPreview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	var req struct {
		LineID      string `json:"lineId"`
		WindowStart string `json:"windowStart"`
		WindowEnd   string `json:"windowEnd"`
		Operation   string `json:"operation"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.LineID == "" || req.WindowStart == "" || req.WindowEnd == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "lineId、windowStart、windowEnd 必填", newTrace(), false, nil)
		return
	}
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	m1 = s.readM1()
	writeJSON(w, http.StatusOK, s.previewRetirementImpact(&m2, m1, req.LineID, req.WindowStart, req.WindowEnd, req.Operation))
}
