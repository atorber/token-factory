package inventory

import (
	"fmt"
	"time"
)

// ============ 统一基础夹具 (06-delivery §5 / R24) ============
//
// R24 基准夹具: 一个中心下的工厂租入 6 台八卡工作节点共 48 张工作卡,
// 全部健康、无维护与安全余量。B 阶段夹具以五类物理库存口径表达同形结果:
//   已占用 24 + 未占用不可分配 0 + 可用未入群 8 + 已入群未分组 8 + 组内空闲 8 = 48
// 另附“无权限工厂”与“跨中心历史池(factory-default 未绑定)”、待验收替代机
// 型夹具, 供 V21-01/02/03/04/20 复用。

// FixtureFactoryID / FixtureCenterID are the seeded ids of the base fixture.
const (
	FixtureCenterID        = "center-r24"
	FixtureFactoryID       = "factory-r24"
	FixtureOtherCenterID   = "center-other"
	FixtureNoPermFactoryID = "factory-noperm"
)

// SeedR24 seeds the 6×8=48-card base fixture into st and returns it. Callers use
// NewStoreWith(SeedR24(newState())) or mutate a fresh State.
func SeedR24() *State {
	st := newState()
	now := "2026-12-28T00:00:00Z"
	start := "2027-01-01T00:00:00Z"
	end := "2027-12-31T00:00:00Z"

	st.Centers = append(st.Centers, &Center{
		ID: FixtureCenterID, Code: "hz-01", Region: "hangzhou", Zone: "hz-a",
		Timezone: "Asia/Shanghai", FailureDomains: []string{"az-a", "az-b"},
		ProviderRef: "mock://provider", NetworkProfileRef: "net-template-a",
		Status: CenterActive, ConnectionVerified: true,
		Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
	})
	st.Centers = append(st.Centers, &Center{
		ID: FixtureOtherCenterID, Code: "bj-01", Region: "beijing", Zone: "bj-a",
		Timezone: "Asia/Shanghai", FailureDomains: []string{"az-a"},
		ProviderRef: "mock://provider", NetworkProfileRef: "net-template-b",
		Status: CenterActive, ConnectionVerified: true,
		Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
	})
	st.Factories = append(st.Factories, &Factory{
		ID: FixtureFactoryID, Name: "R24 基准工厂", CenterID: FixtureCenterID,
		OwnerID: "usr-owner-r24", Status: CenterActive, Timezone: "Asia/Shanghai",
		Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
	})
	st.Factories = append(st.Factories, &Factory{
		ID: FixtureNoPermFactoryID, Name: "无权限工厂", CenterID: FixtureOtherCenterID,
		OwnerID: "usr-owner-noperm", Status: CenterActive, Timezone: "Asia/Shanghai",
		Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
	})
	st.Factories = append(st.Factories, &Factory{
		ID: "factory-default", Name: "历史兼容工厂", CenterID: "",
		OwnerID: "usr-admin", Status: CenterActive, Timezone: "UTC", Legacy: true,
		Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
	})
	st.Pools = append(st.Pools,
		&Pool{ID: "pool-" + FixtureFactoryID, FactoryID: FixtureFactoryID, SnapshotAt: now},
		&Pool{ID: "pool-" + FixtureNoPermFactoryID, FactoryID: FixtureNoPermFactoryID, SnapshotAt: now},
	)

	type nodeSeed struct {
		id         string
		membership string
		occupied   int
		groupIdle  int
	}
	seeds := []nodeSeed{
		{"node-a1", MemberJoined, 8, 0},   // A P 组 8 卡已占用
		{"node-a2", MemberJoined, 8, 0},   // A D 组 8 卡已占用
		{"node-a3", MemberJoined, 0, 0},   // A 余 8 卡未分组
		{"node-b1", MemberJoined, 8, 0},   // B 混合组: 8 卡部署
		{"node-b2", MemberJoined, 0, 8},   // B 混合组: 8 卡组内空闲
		{"node-c", MemberNotJoined, 0, 0}, // 未入群 1 台 8 卡
	}
	devSeq := 0
	for _, ns := range seeds {
		serial := "SN-" + ns.id
		node := &Node{
			ID: ns.id, FactoryID: FixtureFactoryID, ProviderID: "prov-r24",
			ExternalNodeID: "ext-" + ns.id, SerialRef: serial, CenterID: FixtureCenterID,
			DeliveryID: "dlv-r24", Machine: "H800-8", Rack: "A-01",
			ManagementAddr: "10.0.0.1", CustomerRef: "cust-a",
			OS: "base-os-1", Network: "net-a", InventoryVersion: 1,
			OccupiedCards: ns.occupied, GroupIdleCards: ns.groupIdle,
			LeaseStatus: LeaseActive, Health: HealthHealthy, Membership: ns.membership,
			Scheduling: SchedEnabled, Takeover: takeoverManaged,
			Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "seed",
		}
		st.Nodes = append(st.Nodes, node)
		for i := 0; i < 8; i++ {
			devSeq++
			st.Devices = append(st.Devices, &Device{
				ID: fmt.Sprintf("dev-%s-%d", ns.id, i), NodeID: ns.id,
				DeviceUUID: fmt.Sprintf("GPU-%04d", devSeq), Type: "gpu", Model: "H800",
				Memory: "80GB", Fabric: "nvlink", Health: HealthHealthy,
				InventoryVersion: 1, Revision: 1, CreatedAt: now,
			})
		}
		st.Leases = append(st.Leases, &Lease{
			ID: "lease-" + ns.id, NodeID: ns.id, DeliveryID: "dlv-r24",
			FactoryID: FixtureFactoryID, Start: start, End: end,
			RateRef: "rate-h800-80", Status: LeaseActive,
			Revision: 1, CreatedAt: now, UpdatedAt: now,
		})
	}
	return st
}

// R24ExpectedBuckets is the R21 five-bucket expectation of SeedR24.
func R24ExpectedBuckets() map[string]int {
	return map[string]int{
		BucketOccupied:          24,
		BucketUnavailableIdle:   0,
		BucketAvailableUnJoined: 8,
		BucketJoinedUnassigned:  8,
		BucketGroupIdle:         8,
	}
}

// ClockFunc returns a deterministic clock pinned a bit before the fixture lease
// start so the base fixture is not expired.
func FixtureClock() func() time.Time {
	return func() time.Time { return time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC) }
}
