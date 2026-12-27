package accounts

import (
	"sort"
	"strings"

	"token-factory/internal/domain"
)

// reconcile builds a per-channel Reconciliation over a period window,
// netting the internal channel's revenue (internal cost-center consumption and
// internal revenue are eliminated in the consolidated view) and surfacing
// usage/pending/charge/ledger differences.
func (s *Service) reconcile(channel, start, end string) []domain.Reconciliation {
	var out []domain.Reconciliation
	s.db.ReadM3(func(st domain.M3State) {
		chargesByReq := map[string]domain.Charge{}
		for _, c := range st.Charges {
			if c.Status != "reversed" {
				chargesByReq[c.RequestID] = c
			}
		}
		usageByReq := map[string]domain.Usage{}
		hasPending := map[string]bool{}
		for _, u := range st.Usages {
			usageByReq[u.RequestID] = u
			if u.Source == "pending" {
				hasPending[u.RequestID] = true
			}
		}
		// group ledgers by channel
		channelLedger := map[string][]domain.AccountLedgerEntry{}
		channelAccounts := map[string]domain.Account{}
		for _, a := range st.Accounts {
			channelAccounts[a.Channel] = a
		}
		for _, e := range st.AccountLedgers {
			channelLedger[e.Channel] = append(channelLedger[e.Channel], e)
		}

		channels := []string{ChannelOpen, ChannelInternal, ChannelEnterprise}
		if channel != "" {
			channels = []string{channel}
		}
		for _, ch := range channels {
			rec := domain.Reconciliation{
				Metadata:    metadataOf("rec-"+ch, 1, "", s.nowStr()),
				Channel:     ch,
				PeriodStart: start,
				PeriodEnd:   end,
				Items:       []domain.ReconciliationItem{},
			}
			var items []domain.ReconciliationItem

			// charge without matching usage or pending-usage → difference.
			for req, c := range chargesByReq {
				u, ok := usageByReq[req]
				if !ok {
					items = append(items, domain.ReconciliationItem{Kind: "charge", ItemKey: c.BusinessKey, Amount: c.Amount, Diff: "missing-usage"})
					continue
				}
				_ = u
			}
			for req := range hasPending {
				if _, ok := chargesByReq[req]; !ok {
					items = append(items, domain.ReconciliationItem{Kind: "pending", ItemKey: req, Amount: "0", Diff: "pending-usage"})
				}
			}
			// internal channel: net revenue elimination rows.
			if ch == ChannelInternal {
				ledgers := channelLedger[ch]
				var revenueSum = ratZero()
				for _, e := range ledgers {
					if e.Kind == kindDebit {
						revenueSum = ratAdd(revenueSum, ratOrZero(e.Amount))
					}
				}
				items = append(items, domain.ReconciliationItem{Kind: "ledger", ItemKey: "internal-revenue-netted", Amount: ratDec(revenueSum), Diff: "netted"})
			}
			// ledger vs charge differences (charge posted but no debit ledger).
			debitCharges := map[string]bool{}
			for _, e := range channelLedger[ch] {
				if e.Kind == kindDebit && e.ChargeID != "" {
					debitCharges[e.ChargeID] = true
				}
			}
			for req, c := range chargesByReq {
				if !debitCharges[c.BusinessKey] && !hasPending[req] {
					items = append(items, domain.ReconciliationItem{Kind: "charge", ItemKey: c.BusinessKey, Amount: c.Amount, Diff: "not-debited"})
				}
			}

			sort.SliceStable(items, func(i, j int) bool { return items[i].Kind < items[j].Kind })
			rec.Items = items
			rec.Status = "balanced"
			for _, it := range items {
				if strings.Contains(it.Diff, "revenue") {
					continue
				}
				rec.Status = "unbalanced"
				break
			}
			out = append(out, rec)
		}
	})
	if out == nil {
		out = []domain.Reconciliation{}
	}
	return out
}
