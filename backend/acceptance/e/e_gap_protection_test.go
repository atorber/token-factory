//go:build e

package e

// V21-19/V21-20 E 侧：故障/退租/资格禁用影响有效锁定的保障缺口审计与保供动作。
// 真实写入口（合同激活 / Reserve / Move / Release）+ 真实 HTTP 读面（gaps / gaps/preview）。
// 「合同激活锁保留 / 故障后旧预览提交失败 / 显式释放成功 / 保供缺口正确」逐项断言。

import (
	"encoding/json"
	"net/http"
	"testing"
)

type eGapContract struct {
	ContractID    string `json:"contractId"`
	ReservationID string `json:"reservationId"`
	LockedIn      int64  `json:"lockedInputTps"`
	LockedOut     int64  `json:"lockedOutputTps"`
	Migratable    bool   `json:"migratable"`
	TargetSupply  string `json:"targetSupply"`
}

type eGapAction struct {
	Kind   string `json:"kind"`
	Supply string `json:"supply"`
}

type eGapAudit struct {
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
	GapIn       int64  `json:"gapInputTps"`
	GapOut      int64  `json:"gapOutputTps"`
	BySupply    []struct {
		LineID       string         `json:"lineId"`
		CommittedIn  int64          `json:"committedInputTps"`
		CommittedOut int64          `json:"committedOutputTps"`
		LockedIn     int64          `json:"lockedInputTps"`
		LockedOut    int64          `json:"lockedOutputTps"`
		GapIn        int64          `json:"gapInputTps"`
		GapOut       int64          `json:"gapOutputTps"`
		Contracts    []eGapContract `json:"contracts"`
		Actions      []eGapAction   `json:"actions"`
	} `json:"bySupply"`
}

type eGapImpact struct {
	Safe      bool           `json:"safe"`
	Blocked   bool           `json:"blocked"`
	AtRiskIn  int64          `json:"atRiskInputTps"`
	AtRiskOut int64          `json:"atRiskOutputTps"`
	Contracts []eGapContract `json:"contracts"`
	Actions   []eGapAction   `json:"actions"`
	Note      string         `json:"note"`
}

func eGaps(t *testing.T, e *eenv, ws, we, lineID string) eGapAudit {
	t.Helper()
	path := "/api/v2/capacity/gaps?windowStart=" + ws + "&windowEnd=" + we
	if lineID != "" {
		path += "&lineId=" + lineID
	}
	rec := eDo(t, e, http.MethodGet, path, ePlanner, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: %d %s", path, rec.Code, rec.Body.String())
	}
	var out eGapAudit
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode gaps: %v (%s)", err, rec.Body.String())
	}
	return out
}

func eGapPreview(t *testing.T, e *eenv, lineID, ws, we, op string) eGapImpact {
	t.Helper()
	rec := eDo(t, e, http.MethodPost, "/api/v2/capacity/gaps/preview", ePlanner, map[string]any{
		"lineId": lineID, "windowStart": ws, "windowEnd": we, "operation": op,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST gaps/preview: %d %s", rec.Code, rec.Body.String())
	}
	var out eGapImpact
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode preview: %v (%s)", err, rec.Body.String())
	}
	return out
}

func hasGapAction(acts []eGapAction, kind string) bool {
	for _, a := range acts {
		if a.Kind == kind {
			return true
		}
	}
	return false
}

// reservationOnLine returns the ledger-reserved and reservation-status for a line.
func reservationOnLine(t *testing.T, e *eenv, contractID, lineID string) (status string, reservedIn, reservedOut int64) {
	t.Helper()
	st := eState(t, e)
	for _, r := range st.Reservations {
		if r.ContractID != contractID {
			continue
		}
		status = r.Status
	}
	reservedIn, reservedOut = 0, 0
	for _, l := range st.CapacityLedgers {
		if l.LineID == lineID {
			reservedIn += l.ReservedInputTps
			reservedOut += l.ReservedOutputTps
		}
	}
	return status, reservedIn, reservedOut
}

// ---- V21-19/20: migratable gap (a faulted supply's lock can move to a healthy one) ----

func TestE_V21_19_20_FaultGapMigratable(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e) // ln-a split 6 units, ln-b mixed 4 units

	// 合同激活锁保留：一个 2 单元保障合同激活在 ln-a。
	ct := eSignedContract(t, e, "g1", 2)
	eActivate(t, e, ct, "ln-a", "", http.StatusOK, "")
	if st := eState(t, e); len(st.Reservations) != 1 || st.Reservations[0].Status != "locked" {
		t.Fatalf("activation must keep a locked reservation: %+v", st.Reservations)
	}

	// 故障（资格禁用/退租）：ln-a 下线，锁定保留、新提交失败（不复用）。
	setLineStatus(t, e, "ln-a", "offline")
	lockUnitsWant(t, e, "ln-a", "si-new", eW0, eW1, 1, http.StatusUnprocessableEntity, "NOT_ELIGIBLE", nil)
	// 旧预览提交失败（SUPPLY_VERSION_STALE 语义由 G-3a 覆盖；这里资格轴 → NOT_ELIGIBLE）。
	lockUnitsWant(t, e, "ln-a", "si-new2", eW0, eW1, 1, http.StatusUnprocessableEntity, "NOT_ELIGIBLE", nil)
	if status, rin, rout := reservationOnLine(t, e, ct, "ln-a"); status != "locked" || rin != 10000 || rout != 2000 {
		t.Fatalf("fault must keep the activation lock: status=%s reserved=%d/%d", status, rin, rout)
	}

	// 保供缺口正确：ln-a C 归 0、L 保留 → gap 10000/2000，可迁移到 ln-b。
	g := eGaps(t, e, eW0, eW1, "")
	if g.GapIn != 10000 || g.GapOut != 2000 || len(g.BySupply) != 1 {
		t.Fatalf("gap audit totals = %d/%d bySupply=%d, want 10000/2000 and 1 supply", g.GapIn, g.GapOut, len(g.BySupply))
	}
	p := g.BySupply[0]
	if p.LineID != "ln-a" || p.CommittedIn != 0 || p.CommittedOut != 0 || p.LockedIn != 10000 || p.LockedOut != 2000 || p.GapIn != 10000 || p.GapOut != 2000 {
		t.Fatalf("ln-a gap point = %+v, want C 0/0 L 10000/2000 gap 10000/2000", p)
	}
	if len(p.Contracts) != 1 || p.Contracts[0].ContractID != ct || !p.Contracts[0].Migratable || p.Contracts[0].TargetSupply != "ln-b" {
		t.Fatalf("ln-a contracts = %+v, want the activation contract migratable to ln-b", p.Contracts)
	}
	if !hasGapAction(p.Actions, "migrate") {
		t.Fatalf("migratable gap must produce a migrate action: %+v", p.Actions)
	}

	// V21-19 影响预览：retire ln-a 被阻断（仍有有效锁定），且给出可迁移结论。
	imp := eGapPreview(t, e, "ln-a", eW0, eW1, "retire")
	if !imp.Blocked || imp.Safe || imp.AtRiskIn != 10000 || imp.AtRiskOut != 2000 {
		t.Fatalf("retire preview = %+v, want blocked with 10000/2000 at risk", imp)
	}
	if len(imp.Contracts) != 1 || !imp.Contracts[0].Migratable || imp.Contracts[0].TargetSupply != "ln-b" {
		t.Fatalf("retire preview contracts = %+v", imp.Contracts)
	}
	// 无锁供给的预览是安全的。
	safe := eGapPreview(t, e, "ln-b", eW0, eW1, "retire")
	if !safe.Safe || safe.Blocked {
		t.Fatalf("ln-b has no lock: preview = %+v, want safe", safe)
	}

	// 显式释放成功：释放旧锁定后缺口清零。
	for _, r := range eState(t, e).Reservations {
		if rec := e.release(t, r); rec.Code != http.StatusOK {
			t.Fatalf("explicit release: %d %s", rec.Code, rec.Body.String())
		}
	}
	g = eGaps(t, e, eW0, eW1, "")
	if g.GapIn != 0 || g.GapOut != 0 || len(g.BySupply) != 0 {
		t.Fatalf("after release gap must clear: %+v", g)
	}
	// 恢复后供给可再次售卖。
	setLineStatus(t, e, "ln-a", "serving")
	lockUnits(t, e, "ln-a", "si-rec", eW0, eW1, 1, nil)
}

// ---- V21-19/20: non-migratable gap (no healthy supply has room → expand/retest) ----

func TestE_V21_19_20_FaultGapNonMigratable(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)

	// ln-b 被占满，ln-a 再故障：其保障无处可迁 → 不可迁移。
	lockUnits(t, e, "ln-b", "si-b1", eW0, eW1, 4, nil)
	ct := eSignedContract(t, e, "g2", 2)
	eActivate(t, e, ct, "ln-a", "", http.StatusOK, "")

	setLineStatus(t, e, "ln-a", "offline")
	g := eGaps(t, e, eW0, eW1, "ln-a")
	if g.GapIn != 10000 || g.GapOut != 2000 || len(g.BySupply) != 1 {
		t.Fatalf("gap = %d/%d bySupply=%d", g.GapIn, g.GapOut, len(g.BySupply))
	}
	p := g.BySupply[0]
	if len(p.Contracts) != 1 || p.Contracts[0].Migratable || p.Contracts[0].TargetSupply != "" {
		t.Fatalf("non-migratable contract = %+v, want migratable=false target empty", p.Contracts)
	}
	// 保供动作：回收批量 / 扩容 / 重测（不可迁移时不可仅靠迁移）。
	for _, kind := range []string{"reclaim", "expand", "retest"} {
		if !hasGapAction(p.Actions, kind) {
			t.Fatalf("non-migratable gap must produce %s action: %+v", kind, p.Actions)
		}
	}
	if hasGapAction(p.Actions, "migrate") {
		t.Fatalf("non-migratable gap must not produce a migrate action: %+v", p.Actions)
	}

	// 影响预览同样把该锁定标为不可迁移。
	imp := eGapPreview(t, e, "ln-a", eW0, eW1, "upgrade")
	if !imp.Blocked || len(imp.Contracts) != 1 || imp.Contracts[0].Migratable {
		t.Fatalf("upgrade preview = %+v", imp)
	}

	// 显式释放后缺口清零，锁定不再保留。
	for _, r := range eState(t, e).Reservations {
		if r.ContractID == ct {
			if rec := e.release(t, r); rec.Code != http.StatusOK {
				t.Fatalf("release: %d %s", rec.Code, rec.Body.String())
			}
		}
	}
	if g := eGaps(t, e, eW0, eW1, ""); g.GapIn != 0 || g.GapOut != 0 {
		t.Fatalf("after release gap must clear: %+v", g)
	}
}
