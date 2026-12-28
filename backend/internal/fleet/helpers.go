package fleet

import (
	"encoding/json"
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/platform"
)

// writeJSON writes a JSON body with status.
func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// writeAPIErr writes a standardized platform.APIError body.
func writeAPIErr(w http.ResponseWriter, status int, code, message string, details map[string]any) {
	if details == nil {
		details = map[string]any{}
	}
	writeJSON(w, status, platform.APIError{Code: code, Message: message, TraceID: auth.RandomID("trace"), Retryable: status == http.StatusServiceUnavailable || status == http.StatusTooManyRequests, Details: details})
}
