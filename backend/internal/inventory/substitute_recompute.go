package inventory

import (
	"context"
	"math/big"
	"strings"
	"time"
)

// SubstituteEvidence is a read-only projection of the offer, delivery schedule,
// demand and current QA result for the requested machine and delivery.
type SubstituteEvidence struct {
	OfferID         string
	QAVersion       string
	Certified       bool
	CardsAvailable  int
	CertifiedCards  int
	MonthlyCardRate string
	AvailableAt     time.Time
	LeadTimeDays    int
}

// SubstituteEvidenceResolver reads authoritative data for the delivery's demand
// and proposed machine. It runs inside the inventory command and must not write
// to or reenter the inventory store.
type SubstituteEvidenceResolver func(context.Context, NodeDelivery, string) (SubstituteEvidence, error)

func WithSubstituteEvidence(resolve SubstituteEvidenceResolver) Option {
	return func(s *Service) { s.substituteEvidence = resolve }
}

func (s *Service) recomputeSubstitute(ctx context.Context, delivery NodeDelivery, machine string, at time.Time, out *SubstituteResult) (SubstituteEvidence, error) {
	if s.substituteEvidence == nil {
		return SubstituteEvidence{}, errInvalid(CodeInvalidArgument, "缺少替代机型供给与认证依据")
	}
	evidence, err := s.substituteEvidence(ctx, delivery, machine)
	if err != nil {
		return evidence, err
	}
	if !evidence.Certified || evidence.QAVersion == "" {
		return evidence, errInvalid(CodeInvalidArgument, "替代机型未通过当前配方认证")
	}
	if delivery.TotalCards <= 0 || evidence.CertifiedCards < delivery.TotalCards || evidence.CardsAvailable < delivery.TotalCards {
		return evidence, errInvalid(CodeInvalidArgument, "替代机型供给或认证卡数不足")
	}
	rate, ok := new(big.Rat).SetString(evidence.MonthlyCardRate)
	if evidence.OfferID == "" || evidence.AvailableAt.IsZero() || evidence.LeadTimeDays < 0 ||
		!ok || rate.Sign() < 0 || strings.ContainsAny(evidence.MonthlyCardRate, "/eExXoObB_") {
		return evidence, errInvalid(CodeInvalidArgument, "替代机型租价或交付依据无效")
	}
	ready := at.UTC().AddDate(0, 0, evidence.LeadTimeDays)
	if evidence.AvailableAt.After(ready) {
		ready = evidence.AvailableAt
	}
	out.RecomputedDate = nowRFC3339(ready)
	out.MonthlyCardRate = evidence.MonthlyCardRate
	out.RecomputedCost = new(big.Rat).Mul(rate, big.NewRat(int64(delivery.TotalCards), 1)).FloatString(2)
	return evidence, nil
}
