//go:build f

// Package f 承载 V2.1 F 阶段（联验）的验收套件：V21-23 迁移演练、V21-24 崩溃/恢复、
// V21-27 负载与性能观测。浏览器端到端（V21-25/26）由 qa/v2.1/scripts 下的真实 Chrome
// 脚本覆盖，证据落 qa/v2.1/f-evidence/browser/；V21-28 V2.0 回归复用 acceptance/m0..m5。
//
// 纪律：全部测试使用隔离临时目录（t.TempDir / /tmp 副本），绝不触碰仓库 data/、
// 不接触真实机器/SSH/kubeconfig/凭据、不执行原地升级或自动 apply。
package f