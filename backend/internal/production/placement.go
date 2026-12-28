package production

// D-track 产线集群选址、单集群约束与整机/隔离卡位校验 (docs/v2.1/02-domain.md;
// 04-rules.md R22/D-16; 06-delivery V21-11; A-CONTRACTS §1.3 D-14/D-16/D-17/D-19).
// 一条产线版本限单集群；跨集群迁移 = 新版本 + 切流 + 排空旧版，不改写旧版历史。

import "strings"

// LinePlacement pins a production line revision to exactly one cluster, with a
// placement version and (after acceptance) an acceptance reference. It mirrors
// the frozen v21.LinePlacementExt shape; production keeps its own D-owned type
// so the frozen domain.LineRevision stays untouched.
type LinePlacement struct {
	LineRevisionID   string `json:"lineRevisionId"`
	ClusterID        string `json:"clusterId"`
	PlacementVersion int    `json:"placementVersion"`
	AcceptanceRef    string `json:"acceptanceRef,omitempty"` // 联合验收引用，验收前为空
}

// PinCluster reports an error when the placement would move a revision to a
// different cluster. A single line revision is pinned to exactly one cluster
// (D-14); the only legal path to another cluster is a NEW revision, which the
// caller mints separately — PinCluster merely refuses to re-pin an
// already-placed revision.
func PinCluster(existing *LinePlacement, clusterID string) error {
	clusterID = strings.TrimSpace(clusterID)
	if existing == nil || existing.ClusterID == "" {
		return nil
	}
	if clusterID != existing.ClusterID {
		return &clusterMismatch{existing: existing.ClusterID, want: clusterID}
	}
	return nil
}

type clusterMismatch struct{ existing, want string }

func (e *clusterMismatch) Error() string {
	return "line revision pinned to cluster " + e.existing + "; migrate requires a new revision (not " + e.want + ")"
}

// MigrateClassification reports whether a target cluster requires a new revision
// (true) or keeps the current one (false). It never mutates history: a
// cross-cluster move is a new version + cut flow + drain old version.
func MigrateClassification(current *LinePlacement, targetCluster string) (needNewRevision bool) {
	return current != nil && current.ClusterID != "" && current.ClusterID != strings.TrimSpace(targetCluster)
}

// MachinePool is the idle-card view of one physical node available for a
// placement (整机进组、整卡分组；一台整机通常 8 卡).
type MachinePool struct {
	NodeID          string `json:"nodeId"`
	CardsPerNode    int    `json:"cardsPerNode"`              // 整机卡数
	FreeCards       int    `json:"freeCards"`                 // 空闲可部署卡数
	ExclusiveTenant string `json:"exclusiveTenant,omitempty"` // 非空 = 专属资源（空闲不借他租户）
}

// ReplicaPlacement is one replica's card demand for the V21-11 guard. A replica
// may not span machines unless CrossMachineVerified is true (明确配方 + 已验证互联,
// D-16); a whole-machine replica (e.g. 8 卡 = 整机) therefore cannot be assembled
// from two 4-card machines.
type ReplicaPlacement struct {
	CardsPerReplica      int    `json:"cardsPerReplica"`
	Replicas             int    `json:"replicas"`
	Tenant               string `json:"tenant,omitempty"` // 请求方专属租户
	CrossMachineVerified bool   `json:"crossMachineVerified,omitempty"`
}

// CardDenial explains a V21-11 refusal, split into 碎片 (fragment) and 隔离
// (isolation) outcomes.
type CardDenial struct {
	Reason string `json:"reason"` // fragment | isolation
	Detail string `json:"detail"`
}

// CheckCardPlacement validates a replica placement against V21-11:
//  1. 隔离: a machine whose cards are exclusive to another tenant must not be
//     borrowed, even when idle (专属资源空闲不借他租户).
//  2. 碎片: a single replica that must fit one machine cannot be assembled by
//     summing free cards across machines (两台各四卡凑一台八卡).
func CheckCardPlacement(req ReplicaPlacement, machines []MachinePool) (bool, CardDenial) {
	if req.CardsPerReplica <= 0 || req.Replicas <= 0 {
		return false, CardDenial{Reason: "fragment", Detail: "cardsPerReplica 与 replicas 须为正整数"}
	}
	for _, m := range machines {
		if e := m.ExclusiveTenant; e != "" && e != req.Tenant {
			return false, CardDenial{
				Reason: "isolation",
				Detail: "节点 " + m.NodeID + " 为专属资源（归属 " + e + "），空闲也不可跨租户借用",
			}
		}
	}
	if !req.CrossMachineVerified {
		maxFree := 0
		for _, m := range machines {
			if m.FreeCards > maxFree {
				maxFree = m.FreeCards
			}
		}
		if maxFree < req.CardsPerReplica {
			return false, CardDenial{
				Reason: "fragment",
				Detail: "单机空闲卡不足整副本，整机副本不可两台各半凑足（需明确配方+已验证互联方可跨机）",
			}
		}
	}
	return true, CardDenial{}
}

// DeviceMismatchAction reports the required handling when an actual device list
// does not match the placement intent: isolate the placement pending a recheck
// (实际设备不符即隔离核对).
func DeviceMismatchAction() string { return "isolate_recheck" }
