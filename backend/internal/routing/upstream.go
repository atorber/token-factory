package routing

import (
	"context"
	"fmt"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// MockUpstream is the configurable OpenAI-compatible mock upstream (T09/T11):
// injectable stream-abort / delay / failure / omit-usage. It satisfies
// platform.UpstreamAdapter.
type MockUpstream struct {
	configs map[string]domain.MockUpstreamConfig
	clock   func() time.Time
}

var _ platform.UpstreamAdapter = (*MockUpstream)(nil)

// NewMockUpstream builds a mock keyed by endpointId. configs may be empty (then
// every invoke succeeds with measured usage).
func NewMockUpstream(configs []domain.MockUpstreamConfig) *MockUpstream {
	m := &MockUpstream{configs: map[string]domain.MockUpstreamConfig{}, clock: time.Now}
	for _, c := range configs {
		m.configs[c.EndpointID] = c
	}
	return m
}

// Invoke performs one attempt (stream or not) against the mock upstream,
// surfacing usage (or pending/unknown-usage marker) and partial-delivery facts.
func (m *MockUpstream) Invoke(ctx context.Context, in platform.UpstreamInput) (platform.UpstreamResult, error) {
	cfg, ok := m.configs[in.EndpointID]
	if !ok {
		cfg = domConfig(in.EndpointID, "")
	}
	if cfg.DelayMs > 0 {
		select {
		case <-ctx.Done():
			return platform.UpstreamResult{Failed: true, FailureReason: "context cancelled during delay"}, ctx.Err()
		case <-time.After(time.Duration(cfg.DelayMs) * time.Millisecond):
		}
	}
	usage := domain.Usage{Source: usageMeasured, InputTokens: 10, OutputTokens: 5}
	if cfg.OmitUsage {
		usage = domain.Usage{Source: usagePending}
	}
	if in.Stream && cfg.StreamAbortAfter > 0 {
		// 流式已交付部分内容后中断 → partial delivered, 禁拼另一模型回答.
		return platform.UpstreamResult{
			Usage:            usage,
			PartialDelivered: true,
			Failed:           true,
			FailureReason:    "stream aborted",
		}, nil
	}
	if failRate := parseRate(cfg.FailureRate); failRate >= 1 {
		return platform.UpstreamResult{
			Usage:         usage,
			Failed:        true,
			FailureReason: "upstream error",
		}, nil
	}
	return platform.UpstreamResult{Usage: usage}, nil
}

func domConfig(endpointID, _ string) domain.MockUpstreamConfig {
	return domain.MockUpstreamConfig{EndpointID: endpointID}
}

func parseRate(s string) float64 {
	var f float64
	fmt.Sscanf(s, "%f", &f)
	return f
}

// Invoke forwards to the configured upstream so routing.Service satisfies
// platform.UpstreamAdapter itself (the gateway chains one adapter).
func (s *Service) Invoke(ctx context.Context, in platform.UpstreamInput) (platform.UpstreamResult, error) {
	if s.upstream == nil {
		return platform.UpstreamResult{Failed: true, FailureReason: "no upstream"}, nil
	}
	return s.upstream.Invoke(ctx, in)
}

// AttemptRecord is the gateway's post-invoke record for one attempt (T11).
type AttemptRecord struct {
	RequestID  string
	AttemptNo  int
	LineID     string
	GroupID    string
	InstanceID string
	Cost       string // priced cost of this attempt (0 ok; failures keep their cost)
	Result     platform.UpstreamResult
}

// RecordAttempt persists one attempt + its usage (UsageRecorded) and advances the
// Request status (partial on stream abort), idempotent on (requestId,attemptNo).
// source=pending marks unknown-usage 挂账; failed attempts keep their cost.
func (s *Service) RecordAttempt(ctx context.Context, in AttemptRecord) (domain.Attempt, error) {
	var attempt domain.Attempt
	usage := in.Result.Usage
	op := platform.Operation{
		Scope:         "routing:attempt",
		Key:           fmt.Sprintf("attempt:%s:%d", in.RequestID, in.AttemptNo),
		PayloadDigest: fmt.Sprintf("%x", []byte(in.Result.FailureReason+usage.Source)),
	}
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: op,
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			a, res := s.ApplyAttempt(m, tx, in)
			attempt = a
			return res, nil
		},
	}})
	if err != nil {
		return attempt, err
	}
	return attempt, nil
}

// ApplyAttempt appends one Attempt + its derived Usage, emits UsageRecorded and
// advances the matching Request's status inside an existing commit transaction.
// Integration folds it into a combined settlement commit (D1 fewer fsyncs).
func (s *Service) ApplyAttempt(st *domain.M3State, tx platform.Tx, in AttemptRecord) (domain.Attempt, platform.Result) {
	now := s.nowStr()
	outcome := attemptSuccess
	status := reqDelivered
	if in.Result.Failed {
		if in.Result.PartialDelivered {
			outcome = attemptPartial
			status = reqPartial
		} else {
			outcome = attemptFailed
			status = reqFailed
		}
	}

	usage := in.Result.Usage
	usage.Metadata = metadataOf(auth.RandomID("usage"), 1, "", now)
	usage.RequestID = in.RequestID
	usage.AttemptNo = in.AttemptNo
	usage.RecordedAt = now
	if usage.UsageKey == "" {
		usage.UsageKey = auth.RandomID("ukey")
	}
	if usage.Source == "" {
		usage.Source = usageMeasured
	}

	instanceID := in.InstanceID
	if instanceID == "" {
		instanceID = s.instanceFor(in.LineID, in.GroupID)
	}
	attempt := domain.Attempt{
		Metadata:         metadataOf(auth.RandomID("att"), 1, "", now),
		RequestID:        in.RequestID,
		AttemptNo:        in.AttemptNo,
		LineID:           in.LineID,
		GroupID:          in.GroupID,
		InstanceID:       instanceID,
		Outcome:          outcome,
		PartialDelivered: in.Result.PartialDelivered,
		Usage:            usage,
		Cost:             in.Cost,
		FailureReason:    in.Result.FailureReason,
	}

	st.Attempts = append(st.Attempts, attempt)
	st.Usages = append(st.Usages, usage)
	tx.Emit(event(map[string]string{"requestId": in.RequestID, "inputTokens": itoa(usage.InputTokens), "hitTokens": itoa(usage.HitTokens), "outputTokens": itoa(usage.OutputTokens), "source": usage.Source}, "UsageRecorded", usage.ID, now, traceDigest(in.RequestID)))
	for i := range st.Requests {
		if st.Requests[i].RequestID == in.RequestID {
			st.Requests[i].Status = status
			st.Requests[i].UpdatedAt = now
		}
	}
	return attempt, platform.Result{Status: 200, Body: marshalBody(attempt)}
}

func itoa(n int64) string {
	return fmt.Sprintf("%d", n)
}
