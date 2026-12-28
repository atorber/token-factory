package analytics

import (
	"math/big"
	"strings"
)

// Fixed-point decimal arithmetic (big.Rat), identical to costing/accounts.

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

func ratFromInt(v int64) *big.Rat   { return new(big.Rat).SetInt64(v) }
func ratAdd(a, b *big.Rat) *big.Rat { return new(big.Rat).Add(a, b) }
func ratSub(a, b *big.Rat) *big.Rat { return new(big.Rat).Sub(a, b) }
func ratMul(a, b *big.Rat) *big.Rat { return new(big.Rat).Mul(a, b) }
func ratDiv(a, b *big.Rat) *big.Rat { return new(big.Rat).Quo(a, b) }
func ratCmp(a, b *big.Rat) int      { return a.Cmp(b) }
func ratZero() *big.Rat             { return new(big.Rat) }
func ratIsZero(a *big.Rat) bool     { return a.Sign() == 0 }

func ratOrZero(s string) *big.Rat {
	r, ok := ratFromDecimal(s)
	if !ok {
		return ratZero()
	}
	return r
}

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
