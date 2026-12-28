package fixtures

// Adapter fault-injection configs (A-CONTRACTS §2.7 "Simulation fixtures 与故障
// 注入场景"). These are CONTRACT-SHAPED configs with no execution semantics:
// the C track builds mocks that consume these to trigger specific failure
// modes; the QA acceptance suite toggles them per V21-05/06/08/09/20.

// BootstrapFailure selects a first-takeover failure mode (V21-05).
type BootstrapFailure struct {
	HostMismatch    bool // 主机不符 → 停止
	CredentialExpired bool // 凭据过期 → 停止
	InstallInterrupt  bool // 安装中断 → 可从最后核实步骤恢复
}

// AgentFailure selects a continuous-management failure mode (V21-06).
type AgentFailure struct {
	DuplicateRegister bool  // 重复注册 → 仅一个有效身份
	Disconnect        bool  // 失联 → 禁新增
	OutOfOrder        bool  // 乱序上报
	Reconnect         bool  // 重连复核
	StaleGeneration   int   // >0 → 过时代次报告被拒，仅留审计
	CertRotation      bool  // 证书轮换
}

// ClusterFailure selects a cluster-building/ops failure mode
// (V21-07/08/09/10/19).
type ClusterFailure struct {
	PartialJoin    bool   // 部分入群 → 按 UID 核对只补失败步骤
	NetworkConflict bool  // 地址段冲突 → 阻断建群
	GPUInvisible   bool   // 设备插件缺卡 → 不能标就绪/不生成可用卡
	JoinTimeout    bool   // 加入/退出超时
	ProbeFailure   bool   // 调度探测失败
}

// ReceiptFailure selects a release/callback failure mode (V21-20/V21-24).
type ReceiptFailure struct {
	Timeout      bool // 退租回执超时 → 待核对期间不复用
	Duplicate    bool // 回执重复到达 → 只生效一次
	LostResponse bool // 外部成功但回执丢失 → 先查再补记，无证据不释放
}

// AllFaultModes returns the full matrix of first-phase simulated fault modes;
// used by the scaffolding to prove the injection surface is fully enumerated.
func AllFaultModes() (BootstrapFailure, AgentFailure, ClusterFailure, ReceiptFailure) {
	return BootstrapFailure{HostMismatch: true, CredentialExpired: true, InstallInterrupt: true},
		AgentFailure{DuplicateRegister: true, Disconnect: true, OutOfOrder: true, Reconnect: true, StaleGeneration: 1, CertRotation: true},
		ClusterFailure{PartialJoin: true, NetworkConflict: true, GPUInvisible: true, JoinTimeout: true, ProbeFailure: true},
		ReceiptFailure{Timeout: true, Duplicate: true, LostResponse: true}
}