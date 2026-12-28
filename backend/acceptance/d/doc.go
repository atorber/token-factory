//go:build d

// Package d hosts the D-track (产线与服务: 配方/基线/产线/服务接入/统一调度) black-box
// acceptance tests. It is compiled only under -tags=d, never affecting the default
// `go test ./...` baseline.
//
// Run:
//
//	go test -race -tags=d ./acceptance/d/...
//	go test -race -tags=d ./acceptance/d/... -run 'TestR24|TestV21'
//
// Coverage (docs/v2.1/06-delivery.md V21-xx; evidence level D2/D3):
//
//	V21-11 整机八卡不可两台各四卡拼凑、跨租户借专属卡拒绝 (production.CheckCardPlacement)
//	V21-12 混合线扩容预热失败只释放本次增量、分离线 D 组独立扩容 (production routes + pure logic)
//	V21-13 R24 正常 48 卡夹具 + 重复挂商品/端点去重 (C3 supplyId)
//	V21-14 A·D 失效迁移两单元 → 缺口 3 单元 (v21 C/L/S/gap)
//	V21-15 命中率 70%→40% 未命中 15k→30k，客户无加价 + 触发保供动作 (D 提供路由/QA 证据)
//	V21-16 指定模型不换模型、智能仅在授权集切换 (routing.ModelSwitchAllowed)
//	V21-17 流式中断不拼接、批量成功行不重复收费、跨集群重试不重置幂等键
//
// The D-side write-path data contract (SUPPLY_VERSION_STALE / NOT_ELIGIBLE /
// SELLABLE_ZERO / CAPACITY_CONFLICT) is the frozen v21 golden semantics (C1/C2/C3);
// re-running those on the REAL Reserve/activate/Move write path is the E-track
// integration acceptance (G-1..G-6), which D hands over via routing.SupplyResolution
// + v21.SupplyWindow (see routing/binding.go).
//
// All tests use t.TempDir()-derived isolated data; the repository data/ directory
// is never read or written.
package d
