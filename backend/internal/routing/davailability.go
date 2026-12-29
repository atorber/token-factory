package routing

import (
	"token-factory/internal/domain"
	"token-factory/internal/quality"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/v21"
)

// unavailableBoundLines projects D supply eligibility and endpoint publication
// into the shared M3 router used by chat, embeddings and batch rows. Lines
// without D bindings continue to use their existing M3 supply facts.
func (s *Service) unavailableBoundLines() map[string]bool {
	reader := s.attributionReader()
	if reader == nil {
		return nil
	}
	var bindings []v21.ServiceBinding
	s.bindings.Snapshot(func(items []v21.ServiceBinding) {
		bindings = append(bindings, items...)
	})
	if len(bindings) == 0 {
		return nil
	}

	var m1 domain.M1State
	reader.ReadM1(func(state domain.M1State) { m1 = state })
	lineForRevision := make(map[string]string, len(m1.LineRevisions))
	for _, rev := range m1.LineRevisions {
		lineForRevision[rev.ID] = rev.LineID
	}
	endpoints := make(map[string]domain.LineEndpoint, len(m1.LineEndpoints))
	for _, endpoint := range m1.LineEndpoints {
		endpoints[endpoint.ID] = endpoint
	}

	eligibility := make(map[string]quality.SupplyEligibility)
	if db, ok := reader.(dstore.DStore); ok {
		dstore.NewStoreCollection[quality.SupplyEligibility](db, dstore.SupplyEligibilitiesSlot).Snapshot(func(items []quality.SupplyEligibility) {
			for _, item := range items {
				if item.Revision > eligibility[item.SupplyID].Revision {
					eligibility[item.SupplyID] = item
				}
			}
		})
	}

	managed, available := map[string]bool{}, map[string]bool{}
	for _, binding := range bindings {
		lineID := lineForRevision[binding.LineRevisionID]
		if lineID == "" {
			continue
		}
		managed[lineID] = true
		endpoint := endpoints[binding.EndpointID]
		if binding.Status != "available" || binding.Weight <= 0 ||
			endpoint.LineRevisionID != binding.LineRevisionID || endpoint.Status != "healthy" {
			continue
		}
		supply := s.resolveEndpointSupply(binding)
		if supply.SupplyID == "" {
			continue
		}
		if current, known := eligibility[supply.SupplyID]; known && !current.Eligible {
			continue
		}
		available[lineID] = true
	}
	for lineID := range available {
		delete(managed, lineID)
	}
	return managed
}
