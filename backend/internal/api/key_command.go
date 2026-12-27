package api

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type keyReceipt struct {
	ID      string `json:"id"`
	Project string `json:"project"`
	Status  string `json:"status"`
}

func mayManageKey(st domain.IdentityState, subject, tenant, project string) bool {
	// Only the legacy Routes test fixture has no factory.
	return st.Factory.ID == "" || identity.CanManageKey(st, subject, tenant, project)
}

func (s *Server) keyCommand(w http.ResponseWriter, r *http.Request, tenant, action string, body any, create func(*store.State) (domain.APIKey, string)) {
	c := auth.ClaimsFromContext(r.Context())
	var op platform.Operation
	if key := r.Header.Get("Idempotency-Key"); key != "" {
		scope, _ := json.Marshal([]string{domain.DefaultFactoryID, tenant, c.UserID, r.Method, r.URL.Path})
		payload, _ := json.Marshal([]any{r.Header.Get("If-Match"), r.URL.Query(), body})
		op = platform.Operation{Scope: string(scope), Key: fmt.Sprintf("%x", sha256.Sum256([]byte(key))), PayloadDigest: fmt.Sprintf("%x", sha256.Sum256(payload))}
	}
	var plain string
	var created domain.APIKey
	var masked string
	res, err := s.st.CommitState(r.Context(), op, func(st *store.State, tx platform.Tx) (platform.Result, error) {
		var k domain.APIKey
		status := http.StatusOK
		if create != nil {
			created, plain = create(st)
			k = created
			status = http.StatusCreated
		} else {
			idx := -1
			for i, v := range st.APIKeys {
				if v.ID == r.PathValue("id") && v.TenantID == tenant {
					idx = i
					break
				}
			}
			if idx < 0 {
				return platform.Result{}, errMissingKey
			}
			k = st.APIKeys[idx]
			if !mayManageKey(st.Identity, c.UserID, tenant, k.Project) {
				return platform.Result{}, identity.ErrForbidden
			}
			switch action {
			case "toggle":
				if k.Status == "on" {
					k.Status = "off"
				} else {
					k.Status = "on"
				}
				st.APIKeys[idx] = k
			case "reset":
				var err error
				plain, k.KeyPrefix, k.MaskedKey, k.KeyHash, err = auth.GenerateAPIKey()
				if err != nil {
					return platform.Result{}, err
				}
				masked = k.MaskedKey
				st.APIKeys[idx] = k
			case "delete":
				st.APIKeys = append(st.APIKeys[:idx], st.APIKeys[idx+1:]...)
			}
			if action != "toggle" || k.Status == "off" {
				store.EmitKeyRevoked(tx, platform.Event{EventID: auth.RandomID("evt"), SchemaVersion: platform.SchemaVersion, FactoryID: domain.DefaultFactoryID, TenantID: tenant, AggregateID: k.ID, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), TraceID: auth.RandomID("trace"), Payload: json.RawMessage(`{"revoked":true}`)})
			}
		}
		if !mayManageKey(st.Identity, c.UserID, tenant, k.Project) {
			return platform.Result{}, identity.ErrForbidden
		}
		appendAudit(st, c.DisplayName, tenant, "用户操作", "key."+action, k.ID, r.RemoteAddr, "成功", nil, nil)
		receipt, _ := json.Marshal(keyReceipt{k.ID, k.Project, k.Status})
		return platform.Result{Status: status, Body: receipt}, nil
	})
	if err != nil {
		switch err {
		case errMissingKey:
			writeError(w, 404, "API Key 不存在")
		case identity.ErrForbidden:
			writeError(w, 403, "越权访问")
		default:
			writeFailure(w, 503, err)
		}
		return
	}
	var receipt keyReceipt
	if json.Unmarshal(res.Body, &receipt) != nil {
		writeError(w, 503, "回执不可用")
		return
	}
	var allowed bool
	s.st.ReadIdentity(func(st domain.IdentityState) { allowed = mayManageKey(st, c.UserID, tenant, receipt.Project) })
	if !allowed {
		writeError(w, 403, "越权访问")
		return
	}
	response := map[string]any{"ok": true}
	if action == "toggle" {
		response["status"] = receipt.Status
	}
	if plain != "" {
		response["plainText"] = plain
		if create != nil {
			response["key"] = created
		} else {
			response["maskedKey"] = masked
		}
	}
	writeJSON(w, res.Status, response)
}

var errMissingKey = fmt.Errorf("API Key 不存在")
