//go:build m5

package m5

import (
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/domain"
)

// TestM5FinanceRoleCanBeGrantedBillRead verifies the browser-QA-reported defect
// D1 is closed: the production "finance" role must allow the bill.read action
// (M4-CONTRACTS §4.2) so finance can both close and read bills. The check goes
// through the real identity role-grant HTTP surface (role/action allow-list is
// enforced at grant time).
func TestM5FinanceRoleCanBeGrantedBillRead(t *testing.T) {
	e := newM5Env(t)
	rec := doAPI(t, e, http.MethodPost, "/api/v2/role-grants", m5AdminSubj, "m5-grant-fin-bill-read", map[string]any{
		"subject": "usr-fin-bill", "department": m5Dept, "role": "finance", "action": "bill.read",
		"scope": map[string]any{"factoryId": domain.DefaultFactoryID}, "effect": "allow",
		"reason": "M5 复验 finance bill.read",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("finance role must allow bill.read: %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "该角色不可授此动作") {
		t.Fatalf("finance role still rejects bill.read: %s", rec.Body.String())
	}
}
