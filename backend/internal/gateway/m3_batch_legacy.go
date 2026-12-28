package gateway

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// HandleLegacyBatchCreateV1 is the M5 unified-coverage variant of the legacy
// OpenAI POST /v1/batches submit surface (submit/query only). It keeps the old
// response shape (object/status/input_file_id/completion_window/created_at) and
// the legacy domain.BatchJob persistence, and layers the unified-chain admission
// and idempotency on top:
//
//	Key 鉴权（同一 AuthenticateAPIKey）→ 有效 ServiceItem/账户预算校验（当模型映射到
//	active M3 RoutingProduct 时）→ Idempotency-Key 幂等创建（重放返回同一批次，不
//	重复建单）。
//
// 覆盖边界（M5 报告口径）：legacy /v1/batches 协议仅有提交/查询，无行执行、无取消/
// 重试、无结果下载，因此这里只做「受理鉴权 + 准入 + 幂等」，不产生行级
// Usage/Charge/Accountant 扣款。行级计量/扣款仍在 M3 /api/v2/batches 的
// batch.Service 路径（chainrunner 的 RowRunner）。
//
// 本方法供 api 包接线（server.go 将 POST /v1/batches 指向此处而不是旧的
// handleOpenAICreateBatch），是 M5 交接给集成/QA 的接线点。
func (g *Gateway) HandleLegacyBatchCreateV1(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	var body struct {
		InputFileID      string `json:"input_file_id"`
		Endpoint         string `json:"endpoint"`
		CompletionWindow string `json:"completion_window"`
		Model            string `json:"model"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "invalid JSON", "invalid_request_error")
		return
	}

	// 统一准入：模型映射到 active M3 RoutingProduct 时，要求其 M2 服务项仍有效
	// （撤销即时生效，403）且租户存在 active 账户（402）。未映射到 M3 商品时保留
	// legacy 行为（仅 Key 鉴权 + 租户 active，已由 AuthenticateAPIKey 完成）。
	if model := strings.TrimSpace(body.Model); model != "" {
		var product domain.RoutingProduct
		found := false
		g.st.Read(func(st *store.State) {
			for _, p := range st.M3.RoutingProducts {
				if p.Status == "active" && (p.SKUCode == model || (p.ModelID != "" && p.ModelID == model)) {
					product = p
					found = true
					break
				}
			}
		})
		if found {
			var siID string
			g.st.Read(func(st *store.State) { siID, _, _ = m3ServiceItem(st, product.SKUCode) })
			if siID == "" {
				writeOpenAIError(w, http.StatusForbidden, "service item is not active (contract terminated or superseded)", "service_item_unavailable")
				return
			}
			var accountID string
			g.st.Read(func(st *store.State) { accountID = m3FindAccount(st.M3, tenant.ID) })
			if accountID == "" {
				writeOpenAIError(w, http.StatusPaymentRequired, "no active account for tenant", "insufficient_quota")
				return
			}
		}
	}

	// 幂等：Idempotency-Key 派生稳定 ID，重放返回同一批次，不重复建单。
	jobID := auth.RandomID("bat")
	idem := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idem != "" {
		jobID = "bat-" + digestString("batch:"+idem)[:16]
		var existing *domain.BatchJob
		g.st.Read(func(st *store.State) {
			for i := range st.Batches {
				if st.Batches[i].ID == jobID && st.Batches[i].TenantID == tenant.ID {
					existed := st.Batches[i]
					existed.SamplePrompts = nil // 敏感字段守卫
					existing = &existed
					break
				}
			}
		})
		if existing != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"id":                existing.ID,
				"object":            "batch",
				"status":            existing.Status,
				"input_file_id":     existing.InputFile,
				"completion_window": "24h",
				"created_at":        time.Now().Unix(),
			})
			return
		}
	}

	modelName := strings.TrimSpace(body.Model)
	if modelName == "" {
		modelName = "Qwen3-14B"
	}
	job := domain.BatchJob{
		ID: jobID, Name: "API 批量任务 " + body.InputFileID,
		TenantID: tenant.ID, TenantName: tenant.Name,
		ProductID: "sku-batch", ProductName: "批量 Token", ModelName: modelName,
		InputFile: body.InputFileID, TotalItems: 50, Concurrency: 16, Priority: "中",
		Status: "queued", CreatedAt: time.Now().Format("2006-01-02 15:04"), ETA: "即将执行",
		EstimatedCost: 0.25, RetryCount: 2, Resumable: true,
	}
	if err := g.st.Mutate(func(st *store.State) error {
		st.Batches = append([]domain.BatchJob{job}, st.Batches...)
		return nil
	}); err != nil {
		writeOpenAIError(w, http.StatusServiceUnavailable, "failed to store batch", "unavailable")
		return
	}
	_ = key
	writeJSON(w, http.StatusOK, map[string]any{
		"id":                job.ID,
		"object":            "batch",
		"status":            job.Status,
		"input_file_id":     job.InputFile,
		"completion_window": "24h",
		"created_at":        time.Now().Unix(),
	})
}

// HandleLegacyBatchGetV1 is the M5 unified-coverage variant of the legacy OpenAI
// GET /v1/batches/{id} query surface. It enforces同租户隔离（跨租户/越权不泄露，按
// tenant 过滤返回 404）并执行敏感字段守卫（SamplePrompts 置空，不返回提示词正文）。
func (g *Gateway) HandleLegacyBatchGetV1(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	rawKey := extractBearer(r)
	_, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	var job *domain.BatchJob
	g.st.Read(func(st *store.State) {
		for i := range st.Batches {
			if st.Batches[i].ID == id && st.Batches[i].TenantID == tenant.ID {
				b := st.Batches[i]
				b.SamplePrompts = nil // 敏感字段守卫：不返回提示词正文
				job = &b
				break
			}
		}
	})
	if job == nil {
		writeOpenAIError(w, http.StatusNotFound, "batch not found", "invalid_request_error")
		return
	}
	writeJSON(w, http.StatusOK, job)
}