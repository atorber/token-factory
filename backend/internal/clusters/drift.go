package clusters

import (
	"sort"

	"token-factory/internal/v21"
)

// DriftDifference records one desired-vs-observed drift on a node.
type DriftDifference struct {
	NodeID   string `json:"nodeId"`
	Kind     string `json:"kind"` // member|device
	Expected string `json:"expected"`
	Observed string `json:"observed"`
}

// Drift is the frozen conflict snapshot: observed drift is SAVED as a difference
// and never overwrites business locks / member records (05 §3 定期漂移检测).
type Drift struct {
	ObservedAt  string            `json:"observedAt"`
	Differences []DriftDifference `json:"differences"`
}

// ImpactPreview is the C-side impact preview for a cluster lifecycle action
// (upgrade/leave/retire): affected nodes/devices/placements + a safe flag. The
// endpoint/lock linkage across D/E is supplied at integration (V21-19 联动接口).
type ImpactPreview struct {
	Action           string   `json:"action"`
	AffectedNodes    []string `json:"affectedNodes"`
	AffectedDevices  []string `json:"affectedDevices"`
	ActivePlacements int      `json:"activePlacements"`
	Safe             bool     `json:"safe"`
	Reasons          []string `json:"reasons,omitempty"`
}

// PreviewImpact reports what a lifecycle action would affect and whether the C
// side blocks it (unsafe), without mutating anything.
func (s *Service) PreviewImpact(clusterID, action string) *ImpactPreview {
	var out *ImpactPreview
	s.store.View(func(st *state) {
		c := st.Clusters[clusterID]
		out = &ImpactPreview{Action: action, Safe: true}
		if c == nil {
			out.Safe = false
			out.Reasons = append(out.Reasons, "cluster_not_found")
			return
		}
		devices := map[string]bool{}
		for _, m := range st.Members {
			if m.ClusterID != clusterID {
				continue
			}
			out.AffectedNodes = append(out.AffectedNodes, m.NodeID)
			for _, d := range m.Cards {
				devices[d] = true
			}
			if action == "upgrade" && (m.State == v21.MemberDraining || m.State == v21.MemberVerify) {
				out.Safe = false
				out.Reasons = append(out.Reasons, "member_draining_or_verify:"+m.NodeID)
			}
		}
		for d := range devices {
			out.AffectedDevices = append(out.AffectedDevices, d)
		}
		sort.Strings(out.AffectedDevices)
		sort.Strings(out.AffectedNodes)
		for _, p := range st.Placements {
			if p.ClusterGroupID != "" && groupInCluster(st, p.ClusterGroupID, clusterID) && p.State != v21.PlacementReleased {
				out.ActivePlacements++
			}
		}
		if (action == "leave" || action == "retire") && out.ActivePlacements > 0 {
			out.Safe = false
			out.Reasons = append(out.Reasons, "active_placements")
		}
	})
	return out
}

func groupInCluster(st *state, groupID, clusterID string) bool {
	if g := st.Groups[groupID]; g != nil {
		return g.ClusterID == clusterID
	}
	return false
}

// DetectDrift compares the desired member/device set with observed reality. On
// drift it FREEZES the conflict object (saves the difference, marks the cluster
// degraded) and does NOT overwrite member/placement/group records — the whole
// external state is never copied over contract locks (05 §3).
func (s *Service) DetectDrift(clusterID string, observed map[string][]string) (bool, error) {
	var drifted bool
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		var diffs []DriftDifference
		// Observed nodes not in desired members.
		for nid, obsDevs := range observed {
			mid := st.MemberByNode[nid]
			if mid == "" || st.Members[mid].ClusterID != clusterID {
				diffs = append(diffs, DriftDifference{NodeID: nid, Kind: "member", Expected: "member", Observed: "adrift"})
				continue
			}
			m := st.Members[mid]
			want := append([]string{}, m.Cards...)
			sort.Strings(want)
			got := append([]string{}, obsDevs...)
			sort.Strings(got)
			if !equalStrings(want, got) {
				diffs = append(diffs, DriftDifference{NodeID: nid, Kind: "device", Expected: joinComma(want), Observed: joinComma(got)})
			}
		}
		// Desired members not observed (missing from reality).
		for _, m := range st.Members {
			if m.ClusterID == clusterID {
				if _, ok := observed[m.NodeID]; !ok {
					diffs = append(diffs, DriftDifference{NodeID: m.NodeID, Kind: "member", Expected: "joined", Observed: "absent"})
				}
			}
		}
		if len(diffs) > 0 {
			drifted = true
			differences := diffs
			c.Drift = &Drift{ObservedAt: s.now(), Differences: differences}
			c.Status = v21.ClusterDegraded
			c.Faults = append(c.Faults, "drift")
		} else if c.Drift != nil && c.Status == v21.ClusterDegraded {
			// Drift resolved: clear the frozen conflict (member/lock records intact).
			c.Drift = nil
			c.Faults = removeString(c.Faults, "drift")
			s.applyGates(st, c)
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return drifted, nil
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func joinComma(xs []string) string {
	out := ""
	for i, x := range xs {
		if i > 0 {
			out += ","
		}
		out += x
	}
	return out
}
