package fixtures

// RentalCost is the R26 "80 元整机样例" fixture (docs/v2.1/04-rules.md R26):
// an eight-card node costing 80 yuan/hour; within one hour four cards run
// production, two run a trial-rent test, two idle → 40 / 20 / 20 yuan.
// Amounts use fixed-point decimal strings (the store's money convention), not
// floats.
type RentalCost struct {
	TotalPerHour string // "80" base lease for the whole node
	Cards        int

	ProductionCards int
	TrialRentCards  int
	IdleCards       int

	ProductionShare string // "40"
	TrialRentShare  string // "20"
	IdleShare       string // "20"
}

// BuildRentalCost returns the deterministic R26 sample. The invariant the
// self-test checks: shares sum to the total (40+20+20=80) and card counts sum
// to Cards (4+2+2=8).
func BuildRentalCost() RentalCost {
	return RentalCost{TotalPerHour: "80", Cards: 8, ProductionCards: 4, TrialRentCards: 2, IdleCards: 2,
		ProductionShare: "40", TrialRentShare: "20", IdleShare: "20"}
}