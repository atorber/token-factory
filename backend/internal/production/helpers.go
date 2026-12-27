package production

import (
	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// metadataOf builds a v1 metadata block for a newly created aggregate.
func metadataOf(id, factoryID, actorID, now string) domain.Metadata {
	return domain.Metadata{
		ID:        id,
		FactoryID: factoryID,
		Revision:  1,
		CreatedAt: now,
		UpdatedAt: now,
		ActorID:   actorID,
	}
}

func bump(m *domain.Metadata, actorID, now string) {
	m.Revision++
	m.UpdatedAt = now
	m.ActorID = actorID
}

func findLine(st *domain.M1State, id string) *domain.Line {
	for i := range st.Lines {
		if st.Lines[i].ID == id {
			return &st.Lines[i]
		}
	}
	return nil
}

func lineIndex(st *domain.M1State, id string) int {
	for i := range st.Lines {
		if st.Lines[i].ID == id {
			return i
		}
	}
	return -1
}

func findRevision(st *domain.M1State, lineID, revID string) *domain.LineRevision {
	for i := range st.LineRevisions {
		if st.LineRevisions[i].LineID == lineID && st.LineRevisions[i].ID == revID {
			return &st.LineRevisions[i]
		}
	}
	return nil
}

func activeRevision(st *domain.M1State, lineID string) *domain.LineRevision {
	var best *domain.LineRevision
	for i := range st.LineRevisions {
		r := &st.LineRevisions[i]
		if r.LineID != lineID || r.Status == RevRetired {
			continue
		}
		if best == nil || r.CreatedAt > best.CreatedAt {
			best = r
		}
	}
	return best
}

func groupRole(g domain.ResourceGroup) string { return g.Role }

func revisionGroups(st *domain.M1State, revisionID string) []domain.ResourceGroup {
	var out []domain.ResourceGroup
	for _, g := range st.ResourceGroups {
		if g.LineRevisionID == revisionID {
			out = append(out, g)
		}
	}
	return out
}

func findGroup(st *domain.M1State, id string) *domain.ResourceGroup {
	for i := range st.ResourceGroups {
		if st.ResourceGroups[i].ID == id {
			return &st.ResourceGroups[i]
		}
	}
	return nil
}

func revisionInstances(st *domain.M1State, revisionID string) []domain.Instance {
	var out []domain.Instance
	for _, in := range st.Instances {
		// Instance links to its resource group; resolve group → revision.
		for _, g := range st.ResourceGroups {
			if g.ID == in.ResourceGroupID && g.LineRevisionID == revisionID {
				out = append(out, in)
				break
			}
		}
	}
	return out
}

func revisionEndpoint(st *domain.M1State, revisionID string) *domain.LineEndpoint {
	for i := range st.LineEndpoints {
		if st.LineEndpoints[i].LineRevisionID == revisionID {
			return &st.LineEndpoints[i]
		}
	}
	return nil
}

func findAcceptance(st *domain.M1State, lineID, acceptanceID string) *domain.LineAcceptance {
	for i := range st.LineAcceptances {
		if st.LineAcceptances[i].ID == acceptanceID && st.LineAcceptances[i].LineID == lineID {
			return &st.LineAcceptances[i]
		}
	}
	return nil
}

func findBaseline(st *domain.M1State, id string) *domain.Baseline {
	for i := range st.Baselines {
		if st.Baselines[i].ID == id {
			return &st.Baselines[i]
		}
	}
	return nil
}

func findRecipe(st *domain.M1State, id string) *domain.RecipeVersion {
	for i := range st.RecipeVersions {
		if st.RecipeVersions[i].ID == id {
			return &st.RecipeVersions[i]
		}
	}
	return nil
}

func findDelivery(st *domain.M1State, id string) *domain.Delivery {
	for i := range st.Deliveries {
		if st.Deliveries[i].ID == id {
			return &st.Deliveries[i]
		}
	}
	return nil
}

// allocatedCardsForDelivery sums allocation cards already placed on a delivery.
func allocatedCardsForDelivery(st *domain.M1State, deliveryID string) int {
	total := 0
	for _, a := range st.Allocations {
		if a.DeliveryID == deliveryID {
			total += a.Cards
		}
	}
	return total
}

// canAllocate enforces the allocation constraint: the sum of allocations for a
// delivery must not exceed its acceptedCards (M1-CONTRACTS §2.1).
func canAllocate(st *domain.M1State, deliveryID string, extraCards int) bool {
	d := findDelivery(st, deliveryID)
	if d == nil {
		return false
	}
	return allocatedCardsForDelivery(st, deliveryID)+extraCards <= d.AcceptedCards
}

// nextExternalID mints a unique, never-reused instance external id.
func nextExternalID() string { return auth.RandomID("inst") }