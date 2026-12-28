package costing

import (
	"net/http"
	"strconv"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Register mounts the /api/v2 cost surface (§4.1).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/costs/import", s.handleImport)
	mux.HandleFunc("POST /api/v2/costs/allocate", s.handleAllocate)
	mux.HandleFunc("GET /api/v2/costs", s.handleListCosts)
	mux.HandleFunc("POST /api/v2/cost-periods", s.handleCreatePeriod)
	mux.HandleFunc("GET /api/v2/cost-periods", s.handleListPeriods)
	mux.HandleFunc("GET /api/v2/cost-periods/{id}", s.handleGetPeriod)
	mux.HandleFunc("POST /api/v2/cost-periods/{id}/close", s.handleClosePeriod)
}

// ---- POST /api/v2/costs/import ----

type importReq struct {
	SourceKind      string `json:"sourceKind"` // lease | resource | internal
	SourceID        string `json:"sourceId"`   // 外部单据号（去重锚点）
	DeliveryID      string `json:"deliveryId"`
	AllocationID    string `json:"allocationId"`
	ChargeID        string `json:"chargeId"`
	Amount          string `json:"amount"` // 空 = 缺费用，暂估不填零
	Currency        string `json:"currency"`
	PeriodStart     string `json:"periodStart"`
	PeriodEnd       string `json:"periodEnd"`
	Stage           string `json:"stage"`  // L1 | L2 | L3（默认 L1）
	Bucket          string `json:"bucket"` // 默认 production
	ResourceBatchID string `json:"resourceBatchId"`
	ResourceGroupID string `json:"resourceGroupId"`
	OverlapStart    string `json:"overlapStart"`
	OverlapEnd      string `json:"overlapEnd"`
	Reason          string `json:"reason"`
}

func (s *Service) handleImport(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "cost.import", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req importReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.SourceID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "sourceId 必填", newTrace(), false, nil)
		return
	}
	if req.Bucket == "" {
		req.Bucket = BucketProduction
	}
	if !validBucket(req.Bucket) {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "bucket 无效", newTrace(), false, nil)
		return
	}
	if req.Stage == "" {
		req.Stage = StageL1
	}
	if !validStage(req.Stage) {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "stage 无效", newTrace(), false, nil)
		return
	}
	if req.Currency == "" {
		req.Currency = "CNY"
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-import", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		// sourceId dedup: repeat import of the same document adds no cost.
		if ex := findCostSource(st, req.SourceID); ex != nil {
			batch := domain.CostImportBatch{
				Metadata:    metadataOf(auth.RandomID("cib"), 1, actor, now),
				SourceID:    req.SourceID,
				ImportedAt:  now,
				TotalAmount: "0", // 不计入
				Currency:    req.Currency,
				Status:      importBatchDeduplicated,
			}
			st.CostImportBatches = append(st.CostImportBatches, batch)
			appendAudit(tx.Identity(), now, actor, "cost.import", req.SourceID, req.Reason, traceID, nil, map[string]any{"status": "deduplicated"})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
				"status": "deduplicated", "sourceId": req.SourceID, "added": false, "importBatchId": batch.ID,
			})}, nil
		}

		entryStatus := entryImported
		if strings.TrimSpace(req.Amount) == "" {
			entryStatus = entryProvisional // 缺费用 → 暂估，不填零
		}
		src := domain.CostSource{
			Metadata:     metadataOf(auth.RandomID("csrc"), 1, actor, now),
			SourceKind:   orDefault(req.SourceKind, "lease"),
			SourceID:     req.SourceID,
			DeliveryID:   req.DeliveryID,
			AllocationID: req.AllocationID,
			ChargeID:     req.ChargeID,
			Amount:       req.Amount,
			Currency:     req.Currency,
			PeriodStart:  req.PeriodStart,
			PeriodEnd:    req.PeriodEnd,
			Status:       sourceImported,
		}
		st.CostSources = append(st.CostSources, src)

		batch := domain.CostImportBatch{
			Metadata:    metadataOf(auth.RandomID("cib"), 1, actor, now),
			SourceID:    req.SourceID,
			ImportedAt:  now,
			TotalAmount: req.Amount,
			Currency:    req.Currency,
			Status:      importBatchImported,
		}
		st.CostImportBatches = append(st.CostImportBatches, batch)

		entry := domain.CostEntry{
			Metadata:        metadataOf(auth.RandomID("ce"), 1, actor, now),
			ImportBatchID:   batch.ID,
			SourceID:        req.SourceID,
			Stage:           req.Stage,
			Bucket:          req.Bucket,
			Amount:          req.Amount,
			Currency:        req.Currency,
			PeriodStart:     req.PeriodStart,
			PeriodEnd:       req.PeriodEnd,
			ResourceBatchID: req.ResourceBatchID,
			ResourceGroupID: req.ResourceGroupID,
			OverlapStart:    req.OverlapStart,
			OverlapEnd:      req.OverlapEnd,
			Status:          entryStatus,
		}
		st.CostEntries = append(st.CostEntries, entry)

		tx.Emit(event(map[string]any{"sourceId": req.SourceID, "totalAmount": batch.TotalAmount},
			"CostImported", batch.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "cost.import", req.SourceID, req.Reason, traceID, nil, map[string]any{"importBatchId": batch.ID, "entryId": entry.ID})
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"status": "imported", "sourceId": req.SourceID, "added": true,
			"importBatchId": batch.ID, "costSourceId": src.ID, "costEntryId": entry.ID,
			"entryStatus": entryStatus,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/costs/allocate ----

type allocateReq struct {
	CostPeriodID          string            `json:"costPeriodId"`
	AllocationRuleVersion string            `json:"allocationRuleVersion"` // 空则取 active
	PoolID                string            `json:"poolId"`                // 可选
	Weights               []requestWeightIn `json:"weights"`               // 请求权重
	Reason                string            `json:"reason"`
}

type requestWeightIn struct {
	RequestID    string `json:"requestId"`
	MissTokens   int64  `json:"missTokens"`
	HitTokens    int64  `json:"hitTokens"`
	OutputTokens int64  `json:"outputTokens"`
}

func (s *Service) handleAllocate(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "cost.allocate", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req allocateReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.CostPeriodID == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "costPeriodId 与 reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	// 底座费用汇总（M1 ListCharges 只读，读取在写者锁外）用于守恒核对。
	baseTotal := ""
	if s.m1 != nil {
		s.m1.ReadM1(func(st domain.M1State) {
			tot := ratZero()
			for _, c := range st.TrialRentCosts {
				tot = ratAdd(tot, ratOrZero(c.Amount))
			}
			baseTotal = ratDec(tot)
		})
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-allocate", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		p := findCostPeriod(st, req.CostPeriodID)
		if p == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "成本期间不存在"})}, nil
		}
		if p.Status == periodClosed {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "成本期间已关账，不可再分摊"})}, nil
		}
		// 同期间只能分摊一次：已存分摊则拒绝（避免同池重复分摊）。
		for _, a := range st.CostPoolAllocations {
			if a.CostPeriodID == p.ID {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "成本期间已分摊，不可重复"})}, nil
			}
		}
		// rule version (default active)
		rule := findRule(st, req.AllocationRuleVersion)
		if rule == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "分摊规则版本不存在"})}, nil
		}
		a := orDefault(rule.FactorA, "1")
		b := orDefault(rule.FactorB, "1")
		c := orDefault(rule.FactorC, "1")

		// compute weights and persist RequestCostWeight records
		weights := make([]requestWeight, 0, len(req.Weights))
		for _, in := range req.Weights {
			w, okW := computeWeight(in.MissTokens, in.HitTokens, in.OutputTokens, a, b, c)
			if !okW {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(map[string]any{"code": CodeInvalidArgument, "message": "权重系数无效或为负"})}, nil
			}
			weights = append(weights, requestWeight{
				RequestID: in.RequestID, MissTokens: in.MissTokens, HitTokens: in.HitTokens,
				OutputTokens: in.OutputTokens, Weight: w,
			})
			st.RequestCostWeights = append(st.RequestCostWeights, domain.RequestCostWeight{
				Metadata:     metadataOf(auth.RandomID("rcw"), 1, actor, now),
				RequestID:    in.RequestID,
				Period:       p.Period,
				Stage:        StageL1,
				MissTokens:   in.MissTokens,
				HitTokens:    in.HitTokens,
				OutputTokens: in.OutputTokens,
				FactorA:      a, FactorB: b, FactorC: c,
				Weight: w,
			})
		}

		// pool = allocatable production cost in this period (imported, known amount)
		poolRat := ratZero()
		poolID := req.PoolID
		if poolID == "" {
			poolID = p.ID + ":production"
		}
		var poolEntries []int
		for i := range st.CostEntries {
			e := &st.CostEntries[i]
			if e.Status == entryImported && e.Bucket == BucketProduction {
				if amt, okA := ratFromDecimal(e.Amount); okA {
					poolRat = ratAdd(poolRat, amt)
					poolEntries = append(poolEntries, i)
				}
			}
		}
		pool := ratDec(poolRat)

		sigmaW := ratZero()
		for _, w := range weights {
			sw, _ := ratFromDecimal(w.Weight)
			sigmaW = ratAdd(sigmaW, sw)
		}
		sigmaStr := ratDec(sigmaW)

		if ratIsZero(sigmaW) && len(weights) > 0 {
			// 权重和为零 → 挂起，不发射分摊
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
				"status": "suspended", "costPeriodId": p.ID, "poolId": poolID,
				"poolAmount": pool, "sigmaW": "0", "shares": []any{},
			})}, nil
		}

		// 分摊（守恒：可分摊 = Σ share）
		var shares []map[string]any
		for _, w := range weights {
			share, okS := allocShare(pool, w.Weight, sigmaStr)
			if !okS {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(map[string]any{"code": CodeInvalidArgument, "message": "权重和为零，分摊挂起"})}, nil
			}
			alloc := domain.CostPoolAllocation{
				Metadata:              metadataOf(auth.RandomID("cpa"), 1, actor, now),
				CostPeriodID:          p.ID,
				AllocationRuleVersion: rule.Version,
				PoolID:                poolID,
				RequestID:             w.RequestID,
				Weight:                w.Weight,
				ShareAmount:           share,
				Bucket:                BucketProduction,
				Stage:                 StageL1,
			}
			st.CostPoolAllocations = append(st.CostPoolAllocations, alloc)
			shares = append(shares, map[string]any{"requestId": w.RequestID, "weight": w.Weight, "shareAmount": share, "allocationId": alloc.ID})
			tx.Emit(event(map[string]any{"costPeriodId": p.ID, "poolId": poolID, "shareAmount": share},
				"CostAllocated", alloc.ID, 1, now, traceID))
		}

		// mark pool entries allocated; advance period
		for _, i := range poolEntries {
			st.CostEntries[i].Status = entryAllocated
		}
		if p.Status == periodEstimated || p.Status == periodImported {
			p.Status = periodAllocated
		}
		p.UpdatedAt = now

		// conservation: 可分费用 = 已分摊 + 未归属/异常/闲置（差异项）
		cons := s.conservation(st, p.ID, pool)
		appendAudit(tx.Identity(), now, actor, "cost.allocate", p.ID, req.Reason, traceID, nil, cons)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"status": "allocated", "costPeriodId": p.ID, "poolId": poolID,
			"ruleVersion": rule.Version, "poolAmount": pool, "sigmaW": sigmaStr,
			"shares": shares, "conservation": cons,
			"baseCharges": baseTotal, "matchesBase": baseTotal != "" && baseTotal == pool,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// conservation reconciles the period: total imported cost, allocated production
// cost, other-bucket cost and the residual/unattributed difference.
func (s *Service) conservation(st *domain.M4State, periodID, allocatable string) map[string]any {
	total := ratZero()
	allocated := ratZero()
	other := ratZero()
	var differences []map[string]any
	for _, e := range st.CostEntries {
		if e.Bucket == "" {
			continue
		}
		amt, okA := ratFromDecimal(e.Amount)
		if !okA {
			differences = append(differences, map[string]any{"entryId": e.ID, "kind": "unknown", "note": "缺成本不填零"})
			continue
		}
		total = ratAdd(total, amt)
		switch e.Bucket {
		case BucketProduction:
			if e.Status == entryAllocated {
				allocated = ratAdd(allocated, amt)
			}
		default:
			other = ratAdd(other, amt)
		}
	}
	// CostPoolAllocations already equal the allocated production amount.
	diff := ratSub(ratSub(total, other), allocated)
	return map[string]any{
		"allocatable":  allocatable,
		"allocated":    ratDec(allocated),
		"otherBuckets": ratDec(other),
		"total":        ratDec(total),
		"residual":     ratDec(diff),
		"balanced":     ratIsZero(diff),
		"differences":  differences,
	}
}

// ---- GET /api/v2/costs (?period=&bucket=&group=&stage=) ----

func (s *Service) handleListCosts(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "cost.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	bucket := r.URL.Query().Get("bucket")
	group := r.URL.Query().Get("group")
	stage := r.URL.Query().Get("stage")
	period := r.URL.Query().Get("period")
	entries := []domain.CostEntry{}
	s.db.ReadM4(func(st domain.M4State) {
		for _, e := range st.CostEntries {
			if bucket != "" && e.Bucket != bucket {
				continue
			}
			if stage != "" && e.Stage != stage {
				continue
			}
			if group != "" && e.ResourceGroupID != group {
				continue
			}
			if period != "" && !(rfcWindowContains(e.PeriodStart, e.PeriodEnd, period)) {
				continue
			}
			entries = append(entries, e)
		}
	})
	if entries == nil {
		entries = []domain.CostEntry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": entries, "nextCursor": ""})
}

// ---- POST /api/v2/cost-periods ----

type createPeriodReq struct {
	Period  string `json:"period"`
	StartAt string `json:"startAt"`
	EndAt   string `json:"endAt"`
	Reason  string `json:"reason"`
}

func (s *Service) handleCreatePeriod(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "cost.import", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req createPeriodReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Period == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "period 与 reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-period", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		if ex := findCostPeriodByLabel(st, req.Period); ex != nil {
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"status": "exists", "costPeriodId": ex.ID, "period": ex.Period})}, nil
		}
		p := domain.CostPeriod{
			Metadata: metadataOf(auth.RandomID("cp"), 1, actor, now),
			Period:   req.Period,
			StartAt:  req.StartAt,
			EndAt:    req.EndAt,
			Status:   periodEstimated,
		}
		st.CostPeriods = append(st.CostPeriods, p)
		appendAudit(tx.Identity(), now, actor, "cost.import", p.ID, req.Reason, traceID, nil, p)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(p)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/cost-periods (?period=) & {id} ----

func (s *Service) handleListPeriods(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "cost.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	period := r.URL.Query().Get("period")
	items := []domain.CostPeriod{}
	s.db.ReadM4(func(st domain.M4State) {
		for _, p := range st.CostPeriods {
			if period != "" && p.Period != period {
				continue
			}
			items = append(items, p)
		}
	})
	if items == nil {
		items = []domain.CostPeriod{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleGetPeriod(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "cost.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	id := r.PathValue("id")
	var out *domain.CostPeriod
	s.db.ReadM4(func(st domain.M4State) { out = findCostPeriod(&st, id) })
	if out == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "成本期间不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, *out)
}

// ---- POST /api/v2/cost-periods/{id}/close ----

type closePeriodReq struct {
	Reason string `json:"reason"`
}

func (s *Service) handleClosePeriod(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "period.close", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req closePeriodReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	ifMatch := r.Header.Get("If-Match")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-period-close", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		p := findCostPeriod(st, id)
		if p == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "成本期间不存在"})}, nil
		}
		// If-Match optimistic concurrency guard on revision.
		if ifMatch != "" && ifMatch != strconv.FormatUint(p.Revision, 10) {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "If-Match 不匹配，成本期间已被并发修改"})}, nil
		}
		if p.Status == periodClosed {
			// 幂等重关：不新增、不改历史
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"status": "closed", "costPeriodId": p.ID, "unitCost": p.UnitCost})}, nil
		}
		if p.Status == periodEstimated {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "成本期间仍是预估态，须先导入/分摊"})}, nil
		}

		// unitCost = production cost / production output tokens；零产量单位成本空.
		productionCost := ratZero()
		outputTokens := int64(0)
		for _, w := range st.RequestCostWeights {
			if w.Period == p.Period {
				outputTokens += w.OutputTokens
			}
		}
		for _, e := range st.CostEntries {
			if e.Bucket == BucketProduction {
				if amt, okA := ratFromDecimal(e.Amount); okA {
					productionCost = ratAdd(productionCost, amt)
				}
			}
		}
		unitCost := ""
		if outputTokens > 0 {
			unitCost = ratDec(ratDiv(productionCost, ratFromInt(outputTokens)))
		}

		p.UnitCost = unitCost
		p.Status = periodClosed
		p.UpdatedAt = now

		// 关账后差额入调整期：残差写末期调整单，引用原行、不改历史.
		cons := s.conservation(st, p.ID, "")
		residual := cons["residual"].(string)
		var adjID string
		if rr, okR := ratFromDecimal(residual); okR && ratCmp(rr, ratZero()) != 0 {
			adj := domain.FinalPeriodAdjustment{
				Metadata:     metadataOf(auth.RandomID("fpa"), 1, actor, now),
				CostPeriodID: p.ID,
				Kind:         kindCostCorrection,
				Amount:       residual,
				RefLineID:    p.ID,
				Status:       "pending",
			}
			st.FinalPeriodAdjustments = append(st.FinalPeriodAdjustments, adj)
			adjID = adj.ID
			tx.Emit(event(map[string]any{"costPeriodId": p.ID, "amount": residual},
				"ProfitAdjustmentPosted", adj.ID, 1, now, traceID))
		}

		tx.Emit(event(map[string]any{"period": p.Period, "status": periodClosed},
			"CostPeriodClosed", p.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "period.close", p.ID, req.Reason, traceID, nil, map[string]any{"unitCost": unitCost, "finalPeriodAdjustmentId": adjID})
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"status": "closed", "costPeriodId": p.ID, "unitCost": unitCost,
			"conservation": cons, "finalPeriodAdjustmentId": adjID,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// ---- selector helpers over M4 state ----

func findCostSource(st *domain.M4State, sourceID string) *domain.CostSource {
	for i := range st.CostSources {
		if st.CostSources[i].SourceID == sourceID {
			return &st.CostSources[i]
		}
	}
	return nil
}

func findCostPeriod(st *domain.M4State, id string) *domain.CostPeriod {
	for i := range st.CostPeriods {
		if st.CostPeriods[i].ID == id {
			return &st.CostPeriods[i]
		}
	}
	return nil
}

func findCostPeriodByLabel(st *domain.M4State, period string) *domain.CostPeriod {
	for i := range st.CostPeriods {
		if st.CostPeriods[i].Period == period {
			return &st.CostPeriods[i]
		}
	}
	return nil
}

func findRule(st *domain.M4State, version string) *domain.AllocationRuleVersion {
	for i := range st.AllocationRules {
		r := &st.AllocationRules[i]
		if version == "" {
			if r.Status == ruleActive {
				return r
			}
			continue
		}
		if r.Version == version {
			return r
		}
	}
	return nil
}

func validBucket(b string) bool {
	switch b {
	case BucketProduction, BucketReserve, BucketIdle, BucketFault, BucketFailureLoss, BucketTest, BucketBuild, BucketAbnormal:
		return true
	}
	return false
}

func validStage(st string) bool { return st == StageL1 || st == StageL2 || st == StageL3 }

func orDefault(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

// rfcWindowContains reports whether the request period label (YYYY-MM /
// YYYY-MM-DD) falls inside the entry's [start,end) left-closed right-open
// window, tolerating label granularity (a month label matches a start of the
// same month).
func rfcWindowContains(start, end, period string) bool {
	if start == "" {
		return true // unbounded left
	}
	if strings.HasPrefix(start, period) {
		return true
	}
	if period < start {
		return false
	}
	if end == "" {
		return true
	}
	return period < end
}
