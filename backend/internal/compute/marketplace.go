package compute

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Marketplace is the mock "base compute" marketplace for the M1-S supply track.
// It satisfies platform.ComputeMarketplace without any network or external
// service: quotes, demand submission, delivery batches, trial/rent/release
// charges and release receipts are all derived deterministically from Config.
type Marketplace struct {
	mu       sync.Mutex
	cfg      Config
	seq      int
	plans    map[string]marketPlan // keyed by external demand id
	released map[string]string     // external delivery id -> release receipt
}

// Config configures the deterministic mock marketplace.
type Config struct {
	// Now returns the current UTC RFC3339 timestamp. Defaults to real time.
	Now func() string
	// Catalog is the base offer book. Each offer's provider+externalId is unique.
	Catalog []domain.Offer
	// Certified marks machines with a certified QA baseline (可售/租金). A machine
	// absent from this map is 待测量 (no baseline): it may only be trial-rented.
	Certified map[string]bool
	// BatchPlan[offerRef] lists the cards of each delivery batch for a demand on
	// that offer. Absent means one batch of min(offer.Cards, quantity). Batches
	// are clamped so their cumulative cards never exceed the demanded quantity.
	BatchPlan map[string][]int
	// Alternatives[offerRef] are the alternative offer refs the base reports when
	// the primary cannot fully satisfy a demand (partial shortage) or is out of
	// stock. The factory must confirm; the adapter never mutates the demand.
	Alternatives map[string][]string
	// OutOfStock[offerRef] means the offer fulfills nothing; only the alternatives
	// are reported and no demand id is returned.
	OutOfStock map[string]bool
	// BillFromLag is the seconds billing start lags the batch's base time.
	BillFromLagSec int
	// TrialHours is the billing window for an uncertified (待测量) machine.
	TrialHours int
	// RentHours is the billing window for a certified machine.
	RentHours int
}

type marketBatch struct {
	extID string // 底座外部批次号 (unique across the factory)
	cards int
}

type marketPlan struct {
	offerRef string
	machine  string
	region   string
	rate     string
	quantity int
	batches  []marketBatch
	trial    bool
	baseTime string
}

var _ platform.ComputeMarketplace = (*Marketplace)(nil)

// NewMarketplace builds a deterministic mock base marketplace.
func NewMarketplace(cfg Config) *Marketplace {
	if cfg.Now == nil {
		cfg.Now = func() string { return time.Now().UTC().Format(time.RFC3339) }
	}
	if cfg.Certified == nil {
		cfg.Certified = map[string]bool{}
	}
	if cfg.TrialHours == 0 {
		cfg.TrialHours = 24
	}
	if cfg.RentHours == 0 {
		cfg.RentHours = 720
	}
	return &Marketplace{cfg: cfg, plans: map[string]marketPlan{}, released: map[string]string{}}
}

// OfferRef is the canonical reference id for an offer, used everywhere an offer
// is referenced (ComputeDemand.OfferID, alternatives). Offers have no id field
// in the frozen schema; the unique key is (provider, externalId).
func OfferRef(o domain.Offer) string { return o.Provider + ":" + o.ExternalID }

// SetCertified flips a machine's baseline certification (可售). This models the
// quality/QA track certifying a baseline; once certified, subsequent flight
// deliveries to that machine recompute a normal rent window (认证后重算交期).
func (m *Marketplace) SetCertified(machine string, certified bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cfg.Certified == nil {
		m.cfg.Certified = map[string]bool{}
	}
	if certified {
		m.cfg.Certified[machine] = true
	} else {
		delete(m.cfg.Certified, machine)
	}
}

func (m *Marketplace) findOffer(ref string) (domain.Offer, bool) {
	for _, o := range m.cfg.Catalog {
		if OfferRef(o) == ref {
			return o, true
		}
	}
	return domain.Offer{}, false
}

func (m *Marketplace) QueryOffers(_ context.Context, region, machine, from, to string) ([]domain.Offer, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]domain.Offer, 0, len(m.cfg.Catalog))
	for _, o := range m.cfg.Catalog {
		if region != "" && o.Region != region {
			continue
		}
		if machine != "" && o.Machine != machine {
			continue
		}
		if from != "" && to != "" {
			if o.BillTo < from || (o.BillFrom > to) {
				continue
			}
		}
		out = append(out, o)
	}
	return out, nil
}

// SubmitDemand submits a demand to the base and returns the external demand id.
// When the primary is out of stock it returns "" and populates d.Alternatives
// (nothing is accepted). When the primary can only partially satisfy quantity it
// returns an external id and additionally populates d.Alternatives for the
// shortfall; the factory must confirm the alternative (never auto-switched).
func (m *Marketplace) SubmitDemand(_ context.Context, d *domain.ComputeDemand) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	offer, ok := m.findOffer(d.OfferID)
	if !ok {
		return "", errors.New("offer not found: " + d.OfferID)
	}
	alt := m.cfg.Alternatives[d.OfferID]
	if alt == nil {
		alt = []string{}
	}
	if m.cfg.OutOfStock[d.OfferID] {
		d.Alternatives = append([]string(nil), alt...)
		return "", nil
	}
	batchCards := m.cfg.BatchPlan[d.OfferID]
	if len(batchCards) == 0 {
		n := offer.Cards
		if n <= 0 || n > d.Quantity {
			n = d.Quantity
		}
		batchCards = []int{n}
	}
	var batches []marketBatch
	cumulative := 0
	for _, c := range batchCards {
		if c <= 0 {
			continue
		}
		if cumulative >= d.Quantity {
			break
		}
		if cumulative+c > d.Quantity {
			c = d.Quantity - cumulative
		}
		batches = append(batches, marketBatch{cards: c})
		cumulative += c
	}
	m.seq++
	extID := fmt.Sprintf("ext-%d", m.seq)
	base := m.cfg.Now()
	for i := range batches {
		batches[i].extID = fmt.Sprintf("%s-b%d", extID, i+1)
	}
	m.plans[extID] = marketPlan{
		offerRef: d.OfferID, machine: offer.Machine, region: offer.Region,
		rate: offer.Rate, quantity: d.Quantity, batches: batches,
		trial: !m.cfg.Certified[offer.Machine], baseTime: base,
	}
	if cumulative < d.Quantity {
		d.Alternatives = append([]string(nil), alt...)
	}
	return extID, nil
}

func shiftTime(t string, sec int) string {
	if sec == 0 {
		return t
	}
	ts, err := time.Parse(time.RFC3339, t)
	if err != nil {
		return t
	}
	return ts.Add(time.Duration(sec) * time.Second).UTC().Format(time.RFC3339)
}

func (m *Marketplace) planForDelivery(deliveryID string) (marketPlan, bool) {
	for _, p := range m.plans {
		for _, b := range p.batches {
			if b.extID == deliveryID {
				return p, true
			}
		}
	}
	return marketPlan{}, false
}

// trialLocked reports whether the machine is currently 待测量 (no certified
// baseline). Re-evaluated at call time so a later certification recomputes the
// delivery window and charge kind (认证后重算交期).
func (m *Marketplace) trialLocked(p marketPlan) bool {
	return !m.cfg.Certified[p.machine]
}

// deliveryLocked reconstructs the base delivery view. Caller holds m.mu.
func (m *Marketplace) deliveryLocked(deliveryID string) (domain.Delivery, bool) {
	p, ok := m.planForDelivery(deliveryID)
	if !ok {
		return domain.Delivery{}, false
	}
	var cards int
	for _, b := range p.batches {
		if b.extID == deliveryID {
			cards = b.cards
			break
		}
	}
	billFrom := shiftTime(p.baseTime, m.cfg.BillFromLagSec)
	hours := m.cfg.RentHours
	if m.trialLocked(p) {
		hours = m.cfg.TrialHours
	}
	d := domain.Delivery{
		ExternalID: deliveryID,
		Machine:    p.machine,
		TotalCards: cards,
		Region:     p.region,
		BillFrom:   billFrom,
		BillTo:     shiftTime(billFrom, hours*3600),
	}
	if receipt, done := m.released[deliveryID]; done {
		d.ReleaseReceipt = receipt
		d.Status = "released"
	}
	return d, true
}

// GetDelivery returns the base view of one delivery batch by its external batch
// number. A batch that does not exist is returned with an empty ExternalID.
func (m *Marketplace) GetDelivery(_ context.Context, deliveryID string) (domain.Delivery, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, _ := m.deliveryLocked(deliveryID)
	return d, nil
}

// Release returns the delivery with a deterministic release receipt. Trial and
// rent charging is accounted by ListCharges; the release settlement references
// the final charge so the factory can reconcile the last charge.
func (m *Marketplace) Release(_ context.Context, deliveryID, reason string) (domain.Delivery, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.deliveryLocked(deliveryID)
	if !ok {
		return domain.Delivery{}, errors.New("delivery not found: " + deliveryID)
	}
	_ = reason // receipt is deterministic regardless of reason; reason surfaces in audit only.
	if _, done := m.released[deliveryID]; !done {
		m.released[deliveryID] = fmt.Sprintf("rel-%s-%s", deliveryID, m.settlementLocked(deliveryID))
	}
	d.ReleaseReceipt = m.released[deliveryID]
	d.Status = "released"
	return d, nil
}

// settlementLocked returns the decimal-string settlement for a batch: rate × cards.
func (m *Marketplace) settlementLocked(deliveryID string) string {
	p, ok := m.planForDelivery(deliveryID)
	if !ok {
		return "0"
	}
	var cards int
	for _, b := range p.batches {
		if b.extID == deliveryID {
			cards = b.cards
			break
		}
	}
	return MulDec(p.rate, cards)
}

// ListCharges returns the deterministic charge lines for a delivery: a
// trial|rent charge plus, once released, a release settlement charge.
func (m *Marketplace) ListCharges(_ context.Context, deliveryID string) ([]domain.TrialRentCost, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.planForDelivery(deliveryID)
	if !ok {
		return []domain.TrialRentCost{}, nil
	}
	d, _ := m.deliveryLocked(deliveryID)
	kind := "rent"
	if m.trialLocked(p) {
		kind = "trial"
	}
	charges := []domain.TrialRentCost{{
		DeliveryID: deliveryID,
		Kind:       kind,
		Amount:     m.settlementLocked(deliveryID),
		Currency:   "CNY",
		From:       d.BillFrom,
		To:         d.BillTo,
	}}
	if receipt, done := m.released[deliveryID]; done {
		_ = receipt
		charges = append(charges, domain.TrialRentCost{
			DeliveryID: deliveryID,
			Kind:       "release",
			Amount:     m.settlementLocked(deliveryID),
			Currency:   "CNY",
			From:       m.cfg.Now(),
			To:         m.cfg.Now(),
		})
	}
	return charges, nil
}

// MulDec multiplies a decimal string (元) by an integer count, returning a
// decimal string with two fraction digits. It never uses floating point.
func MulDec(rate string, n int) string {
	cents, ok := DecCents(rate)
	if !ok {
		return "0"
	}
	return CentsStr(cents * int64(max(n, 0)))
}

// DecCents parses "12", "12.3", "12.34" into integer 0.01 units.
func DecCents(s string) (int64, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	neg := int64(1)
	if s[0] == '-' {
		neg = -1
		s = s[1:]
	}
	intPart := s
	frac := "0"
	if i := strings.IndexByte(s, '.'); i >= 0 {
		intPart = s[:i]
		frac = s[i+1:]
	}
	if intPart == "" {
		intPart = "0"
	}
	iv, err := strconv.ParseInt(intPart, 10, 64)
	if err != nil {
		return 0, false
	}
	if len(frac) > 2 {
		frac = frac[:2]
	}
	for len(frac) < 2 {
		frac += "0"
	}
	fv, err := strconv.ParseInt(frac, 10, 64)
	if err != nil {
		return 0, false
	}
	return neg * (iv*100 + fv), true
}

// CentsStr renders integer 0.01 units back into a "x.yy" decimal string.
func CentsStr(cents int64) string {
	neg := ""
	if cents < 0 {
		neg = "-"
		cents = -cents
	}
	return fmt.Sprintf("%s%d.%02d", neg, cents/100, cents%100)
}
