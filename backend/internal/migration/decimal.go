package migration

import (
	"math/big"
	"strings"
)

// decimalSum sums a set of decimal strings exactly (no float64), returning a
// canonical decimal string. It preserves the maximum fractional scale seen in
// the inputs, so "186420" + "92180" == "278600" while "1.00" + "0.20" == "1.20".
// M0 金额以精确十进制交换，禁止用 float64 累加。
func decimalSum(nums []string) string {
	if len(nums) == 0 {
		return "0"
	}
	type dec struct {
		intPart    string
		fracPart   string
		fracDigits int
		neg        bool
	}
	maxFrac := 0
	parts := make([]dec, 0, len(nums))
	for _, s := range nums {
		s = strings.TrimSpace(s)
		if s == "" {
			s = "0"
		}
		neg := strings.HasPrefix(s, "-")
		s = strings.TrimPrefix(s, "-")
		s = strings.TrimPrefix(s, "+")
		intPart, fracPart := s, ""
		if i := strings.IndexByte(s, '.'); i >= 0 {
			intPart, fracPart = s[:i], s[i+1:]
		}
		if intPart == "" {
			intPart = "0"
		}
		if len(fracPart) > maxFrac {
			maxFrac = len(fracPart)
		}
		parts = append(parts, dec{intPart: intPart, fracPart: fracPart, fracDigits: len(fracPart), neg: neg})
	}

	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(maxFrac)), nil)
	total := new(big.Int)
	for _, p := range parts {
		iv, ok := new(big.Int).SetString(p.intPart, 10)
		if !ok {
			iv = new(big.Int)
		}
		iv.Mul(iv, scale)
		if p.fracPart != "" {
			fv, ok := new(big.Int).SetString(p.fracPart, 10)
			if ok {
				pad := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(maxFrac-p.fracDigits)), nil)
				fv.Mul(fv, pad)
				iv.Add(iv, fv)
			}
		}
		if p.neg {
			iv.Neg(iv)
		}
		total.Add(total, iv)
	}
	return formatScaled(total, maxFrac)
}

func formatScaled(total *big.Int, fracDigits int) string {
	neg := total.Sign() < 0
	abs := new(big.Int).Abs(total)
	if fracDigits == 0 {
		s := abs.String()
		if neg {
			s = "-" + s
		}
		return s
	}
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(fracDigits)), nil)
	q, r := new(big.Int).QuoRem(abs, scale, new(big.Int))
	fs := r.String()
	for len(fs) < fracDigits {
		fs = "0" + fs
	}
	s := q.String() + "." + fs
	if neg {
		s = "-" + s
	}
	return s
}
