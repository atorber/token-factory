//go:build c

// Package c hosts the V2.1 phase-C (接管与集群) black-box acceptance suite. It is
// compiled only under -tags=c and never affects `go test ./...`.
//
//	D1..D3 evidence: isolated in-memory stores + JSON snapshot for crash/restart;
//	adapters are the fault-injectable BootstrapAdapter / AgentTransport rules /
//	ClusterAdapter; no data/ is read or written, no real SSH/kubeconfig/credential
//	is touched — every host fingerprint and cert reference is a virtual identifier.
//
//	go test -race -tags=c ./acceptance/c/...
package c
