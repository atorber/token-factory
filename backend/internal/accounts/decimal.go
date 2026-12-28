package accounts

import (
	"math/big"
	"strings"
)

// Money is fixed-point exact: decimal strings carried as big.Rat, converted to
// decimal only at storage/response boundaries.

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

// fmtRatHalfUp rounds to `prec` fractional digits, half-away-from-zero.
func fmtRatHalfUp(r *big.Rat, prec int) string {
	if prec < 0 {
		prec = 0
	}
	if r == nil {
		return "0"
	}
	ten := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(prec)), nil)
	num := new(big.Int).Set(r.Num())
	den := new(big.Int).Set(r.Denom())
	neg := num.Sign() < 0
	num.Abs(num)
	q, rem := new(big.Int).QuoRem(new(big.Int).Mul(num, ten), den, new(big.Int))
	if new(big.Int).Mul(rem, big.NewInt(2)).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	s := q.String()
	if prec > 0 {
		for len(s) <= prec {
			s = "0" + s
		}
		s = s[:len(s)-prec] + "." + s[len(s)-prec:]
	}
	if neg && q.Sign() != 0 {
		s = "-" + s
	}
	return s
}
