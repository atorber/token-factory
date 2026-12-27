package migration

import (
	"bytes"
	"encoding/json"
	"sort"
)

// rawObj is a generic JSON object view used to read/rewrite legacy business
// objects without dropping unknown fields. Monetary and token fields stay as
// their original JSON text (json.Number-alike) so 旧口径 is preserved verbatim.
type rawObj map[string]json.RawMessage

func decodeRawArray(raw json.RawMessage) ([]rawObj, error) {
	if len(bytes.TrimSpace(raw)) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var out []rawObj
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (o rawObj) has(k string) bool {
	_, ok := o[k]
	return ok
}

// str returns the string value (or "" when absent/null) of key k.
func (o rawObj) str(k string) string {
	v, ok := o[k]
	if !ok || bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
		return ""
	}
	var s string
	if err := json.Unmarshal(v, &s); err != nil {
		return ""
	}
	return s
}

// num returns the exact original text of a numeric field ("186420", "1.20").
func (o rawObj) num(k string) string {
	v, ok := o[k]
	if !ok {
		return ""
	}
	var n json.Number
	if err := json.Unmarshal(v, &n); err != nil {
		return ""
	}
	return n.String()
}

func (o rawObj) i64(k string) int64 {
	v, ok := o[k]
	if !ok {
		return 0
	}
	var n json.Number
	if err := json.Unmarshal(v, &n); err != nil {
		return 0
	}
	i, _ := n.Int64()
	return i
}

func (o rawObj) bool(k string) bool {
	v, ok := o[k]
	if !ok {
		return false
	}
	var b bool
	if err := json.Unmarshal(v, &b); err != nil {
		return false
	}
	return b
}

// envMap 解析 deployments[].envVars（map[string]string），失败返回空 map。
func (o rawObj) envMap() map[string]string {
	v, ok := o["envVars"]
	if !ok {
		return nil
	}
	var m map[string]string
	if err := json.Unmarshal(v, &m); err != nil {
		return nil
	}
	return m
}

func (o rawObj) strArray(k string) []string {
	v, ok := o[k]
	if !ok {
		return nil
	}
	var out []string
	if err := json.Unmarshal(v, &out); err != nil {
		return nil
	}
	return out
}

func (o rawObj) set(k string, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	o[k] = b
}

func (o rawObj) setString(k, s string) {
	o[k] = mustJSON(s)
}

// marshal returns the object re-encoded with sorted keys for determinism.
func (o rawObj) marshal() json.RawMessage {
	b, _ := json.Marshal(o) // encoding/json sorts map keys deterministically
	return b
}

// sortRawByID canonicalizes a slice of raw objects by their "id" field
// (objects without an id sort first under the empty key).
func sortRawByID(in []rawObj) {
	sort.SliceStable(in, func(i, j int) bool {
		return in[i].str("id") < in[j].str("id")
	})
}

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}
