package routing

import (
	"strconv"
	"strings"
	"time"

	"token-factory/internal/domain"
)

// circuitState is the per-candidate circuit breaker state (R4/T09). A candidate
// opens after openAfter failures within circuitWindow; half-open admits
// halfOpenProbe probes and closes once the recovery threshold is met.
type circuitState struct {
	failures  []time.Time
	state     string // closed | open | halfOpen
	probed    int
	probeOK   int
	openedAt  time.Time
	openAfter int // failure count that opens the circuit
}

const (
	circuitClosed   = "closed"
	circuitOpen     = "open"
	circuitHalfOpen = "halfOpen"
)

const defaultOpenAfter = 2

func (s *Service) circuit(key string) *circuitState {
	if s.circuits == nil {
		s.circuits = map[string]*circuitState{}
	}
	c, ok := s.circuits[key]
	if !ok {
		c = &circuitState{state: circuitClosed, openAfter: defaultOpenAfter}
		s.circuits[key] = c
	}
	return c
}

// openCircuit forces a candidate open (test hook and integration signal).
func (s *Service) openCircuit(key string, now time.Time) {
	c := s.circuit(key)
	c.state = circuitOpen
	c.openedAt = now
	c.probed = 0
	c.probeOK = 0
}

func circuitWindow(policy domain.PolicyVersion) time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(policy.CircuitWindow)); err == nil {
		return d
	}
	return 0
}

func recoveryThreshold(policy domain.PolicyVersion) float64 {
	v := strings.TrimSpace(policy.RecoveryThreshold)
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f <= 0 {
		return 0.5
	}
	return f
}

func halfOpenProbe(policy domain.PolicyVersion) int {
	n := policy.HalfOpenProbe
	if n <= 0 {
		n = 1
	}
	return n
}

func (c *circuitState) prune(now time.Time, window time.Duration) {
	if window <= 0 {
		c.failures = c.failures[:0]
		return
	}
	keep := c.failures[:0]
	for _, f := range c.failures {
		if now.Sub(f) <= window {
			keep = append(keep, f)
		}
	}
	c.failures = keep
}

// recordFailure applies one failed attempt to the circuit.
func (c *circuitState) recordFailure(now time.Time, window time.Duration) {
	c.prune(now, window)
	c.failures = append(c.failures, now)
	if c.openAfter <= 0 {
		c.openAfter = defaultOpenAfter
	}
	if len(c.failures) >= c.openAfter {
		c.state = circuitOpen
		c.openedAt = now
		c.probed = 0
		c.probeOK = 0
	}
}

// recordSuccess applies one successful attempt (closes a half-open probe).
func (c *circuitState) recordSuccess(threshold float64) {
	if c.state != circuitHalfOpen {
		return
	}
	c.probed++
	c.probeOK++
	if c.probed > 0 && float64(c.probeOK)/float64(c.probed) >= threshold {
		c.state = circuitClosed
		c.failures = c.failures[:0]
		c.probed = 0
		c.probeOK = 0
	}
}

// verdict returns the routing-relevant state of a circuit after the half-open
// probe allowance: open → exclusion; halfOpen within allowance → probe (allow).
func (c *circuitState) verdict(now time.Time, probeLimit int, cooldown time.Duration) (state string, excluded bool) {
	if c.state != circuitOpen {
		return circuitClosed, false
	}
	if cooldown > 0 && now.Sub(c.openedAt) >= cooldown {
		c.state = circuitHalfOpen
		c.probed = 0
		c.probeOK = 0
	}
	if c.state == circuitHalfOpen {
		if probeLimit > 0 && c.probed >= probeLimit {
			return circuitHalfOpen, true // probe budget spent without recovery
		}
		return circuitHalfOpen, false // half-open probe admitted
	}
	return circuitOpen, true
}
