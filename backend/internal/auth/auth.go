package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"token-factory/internal/domain"
)

type Claims struct {
	UserID      string      `json:"sub"`
	Username    string      `json:"usr"`
	DisplayName string      `json:"name"`
	Role        domain.Role `json:"role"`
	TenantID    string      `json:"tid,omitempty"`
	TenantName  string      `json:"tname,omitempty"`
	Avatar      string      `json:"avatar"`
	Exp         int64       `json:"exp"`
	Iat         int64       `json:"iat"`
}

type Manager struct {
	secret []byte
}

func NewManager(secret string) *Manager {
	if secret == "" {
		secret = "token-factory-dev-jwt-secret-change-in-prod"
	}
	return &Manager{secret: []byte(secret)}
}

func (m *Manager) Sign(u *domain.User, ttl time.Duration) (string, Claims, error) {
	now := time.Now()
	c := Claims{
		UserID:      u.ID,
		Username:    u.Username,
		DisplayName: u.DisplayName,
		Role:        u.Role,
		TenantID:    u.TenantID,
		TenantName:  u.TenantName,
		Avatar:      u.Avatar,
		Iat:         now.Unix(),
		Exp:         now.Add(ttl).Unix(),
	}
	headerBytes, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	payloadBytes, err := json.Marshal(c)
	if err != nil {
		return "", c, err
	}
	hEnc := base64.RawURLEncoding.EncodeToString(headerBytes)
	pEnc := base64.RawURLEncoding.EncodeToString(payloadBytes)
	signingInput := hEnc + "." + pEnc
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signingInput + "." + sig, c, nil
}

func (m *Manager) Verify(token string) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("invalid token format")
	}
	signingInput := parts[0] + "." + parts[1]
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(signingInput))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(expected), []byte(parts[2])) {
		return nil, errors.New("invalid token signature")
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, errors.New("invalid token payload")
	}
	var c Claims
	if err := json.Unmarshal(payloadBytes, &c); err != nil {
		return nil, errors.New("invalid token claims")
	}
	if time.Now().Unix() > c.Exp {
		return nil, errors.New("token expired")
	}
	return &c, nil
}

func HashPassword(pw string) string {
	sum := sha256.Sum256([]byte("tf-pw-salt-v1:" + pw))
	return hex.EncodeToString(sum[:])
}

func VerifyPassword(pw, hash string) bool {
	return hmac.Equal([]byte(HashPassword(pw)), []byte(hash))
}

func HashAPIKey(plain string) string {
	sum := sha256.Sum256([]byte(plain))
	return hex.EncodeToString(sum[:])
}

func GenerateAPIKey() (plain, prefix, masked, hash string, err error) {
	b := make([]byte, 24)
	if _, err = rand.Read(b); err != nil {
		return "", "", "", "", err
	}
	raw := hex.EncodeToString(b)
	plain = "sk-tf-" + raw
	prefix = plain[:12]
	masked = plain[:10] + "****" + plain[len(plain)-4:]
	hash = HashAPIKey(plain)
	return plain, prefix, masked, hash, nil
}

func MaskAPIKey(plain string) string {
	if len(plain) <= 12 {
		return "sk-****"
	}
	return plain[:10] + "****" + plain[len(plain)-4:]
}

func CheckIPWhitelist(whitelist, clientIP string) bool {
	w := strings.TrimSpace(whitelist)
	if w == "" || w == "不限" || w == "*" || w == "0.0.0.0/0" {
		return true
	}
	ipStr := clientIP
	if host, _, err := net.SplitHostPort(clientIP); err == nil {
		ipStr = host
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return true
	}
	// Always allow loopback for single-machine local debugging
	if ip.IsLoopback() {
		return true
	}
	for _, entry := range strings.Split(w, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if strings.Contains(entry, "/") {
			if _, cidr, err := net.ParseCIDR(entry); err == nil && cidr.Contains(ip) {
				return true
			}
		} else if other := net.ParseIP(entry); other != nil && other.Equal(ip) {
			return true
		}
	}
	return false
}

func RandomID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s-%s", prefix, hex.EncodeToString(b))
}

type ctxKey struct{}

func WithClaims(ctx context.Context, c *Claims) context.Context {
	return context.WithValue(ctx, ctxKey{}, c)
}

func ClaimsFromContext(ctx context.Context) *Claims {
	if v, ok := ctx.Value(ctxKey{}).(*Claims); ok {
		return v
	}
	return nil
}

// TenantScope returns the tenant boundary carried by the authenticated caller's
// token claims, or "" when the caller is not tenant-bound (missing claims,
// platform ops, or empty tid). Per M0-CONTRACTS scope semantics an enterprise
// caller must be evaluated in its own tenant; a tenant-scoped grant never
// matches an empty request tenant. Platform ops stay factory-wide.
func TenantScope(ctx context.Context) string {
	c := ClaimsFromContext(ctx)
	if c == nil || c.Role.IsOps() {
		return ""
	}
	return strings.TrimSpace(c.TenantID)
}
