package billing

import (
	"math/big"
	"strings"
)

// Money is fixed-point exact: decimal strings are carried as big.Rat and converted
// to decimal strings only at storage/response boundaries. All billing amounts are
// decimal strings per M4-CONTRACTS.md §2.

func ratFromDecimal(s string) (*big.Rat, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		s = "0"
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil, false
	}
	return r, true
}

func ratFromInt(v int64) *big.Rat { return new(big.Rat).SetInt64(v) }

func ratAdd(a, b *big.Rat) *big.Rat { return new(big.Rat).Add(a, b) }
func ratSub(a, b *big.Rat) *big.Rat { return new(big.Rat).Sub(a, b) }
func ratNeg(a *big.Rat) *big.Rat    { return new(big.Rat).Neg(a) }
func ratCmp(a, b *big.Rat) int      { return a.Cmp(b) }
func ratZero() *big.Rat             { return new(big.Rat) }
func ratIsZero(a *big.Rat) bool     { return a.Sign() == 0 }
func ratIsNeg(a *big.Rat) bool      { return a.Sign() < 0 }

// ratMaxZero returns max(0, r).
func ratMaxZero(r *big.Rat) *big.Rat {
	if r.Sign() < 0 {
		return ratZero()
	}
	return r
}

func ratOrZero(s string) *big.Rat {
	r, ok := ratFromDecimal(s)
	if !ok {
		return ratZero()
	}
	return r
}

// ratDec renders an exact decimal string (trailing zeros trimmed).
func ratDec(r *big.Rat) string {
	if r == nil {
		return "0"
	}
	s := r.FloatString(40)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "" || s == "-" {
		return "0"
	}
	return s
}

// ratRoundToMinUnit rounds to `prec` fractional digits (half-away-from-zero),
// the settlement currency's min-unit rounding (R5 §舍入/尾差).
func ratRoundToMinUnit(r *big.Rat, prec int) *big.Rat {
	if prec < 0 {
		prec = 0
	}
	if r == nil {
		return ratZero()
	}
	ten := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(prec)), nil)
	num := new(big.Int).Set(r.Num())
	den := new(big.Int).Set(r.Denom())
	neg := num.Sign() < 0
	num.Abs(num)
	// half-away-from-zero: q = floor(num*10^prec / den), round up when 2*rem >= den
	q, rem := new(big.Int).QuoRem(new(big.Int).Mul(num, ten), den, new(big.Int))
	if new(big.Int).Mul(rem, big.NewInt(2)).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if neg && q.Sign() != 0 {
		q.Neg(q)
	}
	return new(big.Rat).SetFrac(q, ten)
}

// roundStr rounds a decimal string to `prec` decimal digits (half-up) returning the
// decimal string form.
func roundStr(s string, prec int) (string, bool) {
	r, ok := ratFromDecimal(s)
	if !ok {
		return "", false
	}
	return ratDec(ratRoundToMinUnit(r, prec)), true
}

// currencyPrecision returns the settlement min-unit fractional digits for a
// currency code; defaults to 2 (CNY 分). Unknown currencies fall back to 2.
func currencyPrecision(currency string) int {
	switch strings.ToUpper(strings.TrimSpace(currency)) {
	case "JPY", "KRW", "VND":
		return 0
	default:
		return 2
	}
}
