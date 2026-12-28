package pricing

import (
	"math/big"
	"strings"
)

// Money arithmetic is fixed-point exact: every monetary value is a decimal
// string carried as a big.Rat through intermediate products (R5 §3.2.5 保乘积
// 精度), and only converted back to a decimal string at the billable line.

// ratFromDecimal parses a decimal string ("0.5", "8", "0.0248", "" -> "0").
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

// ratDec renders an exact (terminating) decimal, trimming trailing zeros.
// Non-terminating rationals are cut to 40 fractional digits (display only).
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

// fmtRatHalfUp rounds a rational to `prec` fractional digits, half-away-from-zero
// (financial 四舍五入), returning a plain decimal string.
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
	scaled := new(big.Int).Mul(num, ten)
	q, rem := new(big.Int).QuoRem(scaled, den, new(big.Int))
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

// ratTimes multiplies two decimal strings exactly.
func ratTimes(a, b *big.Rat) *big.Rat {
	if a == nil || b == nil {
		return new(big.Rat)
	}
	return new(big.Rat).Mul(a, b)
}

// ratPlus / ratMinus add/subtract exact rationals.
func ratPlus(a, b *big.Rat) *big.Rat  { return new(big.Rat).Add(a, b) }
func ratMinus(a, b *big.Rat) *big.Rat { return new(big.Rat).Sub(a, b) }

// factorOrOne turns an empty factor into the multiplicative identity "1".
func factorOrOne(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || s == "0" {
		return "1"
	}
	return s
}

// cmpRatToZero reports r < 0.
func ratNeg(r *big.Rat) bool { return r != nil && r.Sign() < 0 }
