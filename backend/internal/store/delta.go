package store

import (
	"bytes"
	"encoding/json"
	"reflect"
)

// M3-W delta commit payload.
//
// A delta commit records the incremental business-state change relative to the
// previous committed post-image (Base == previous sequence) plus the receipt/
// outbox/inbox increments, instead of the full post-image. The delta is a
// deterministic structural diff computed store-internally from the old/new
// post-image bytes, so no M0–M3 business callback signature changes and no
// domain JSON tag changes.
//
// Format (store-defined, JSON):
//   - objects: {"<changedKey>": <sub-diff>, ...}; a key present in old but absent
//     in new encodes as null (delete); only changed keys are present.
//   - arrays: when old is a prefix of new, encode {"$append": [tail...]}; otherwise
//     the whole new array is emitted verbatim (in-place edit / shrink / delete).
//   - scalars: changed values are emitted verbatim; unchanged values are absent.
//
// Numbers are decoded with json.Number so int64/decimals round-trip losslessly.
// The diff is O(business state) in the worst case (unchanged-prefix equality) and
// O(delta) for the append-heavy M3 hot path.

// decodeAny decodes raw JSON preserving number precision via json.Number.
func decodeAny(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

// computeDelta returns a structural diff that transforms old into new, or nil
// when they are equal.
func computeDelta(old, new any) any {
	if reflect.DeepEqual(old, new) {
		return nil
	}
	om, oldIsMap := old.(map[string]any)
	nm, newIsMap := new.(map[string]any)
	if oldIsMap && newIsMap {
		d := map[string]any{}
		for k, nv := range nm {
			ov, ok := om[k]
			if !ok {
				d[k] = nv
				continue
			}
			if sub := computeDelta(ov, nv); sub != nil || !reflect.DeepEqual(ov, nv) {
				d[k] = sub
			}
		}
		for k := range om {
			if _, ok := nm[k]; !ok {
				d[k] = nil // deletion
			}
		}
		if len(d) == 0 {
			return nil
		}
		return d
	}
	oa, oldIsArr := old.([]any)
	na, newIsArr := new.([]any)
	if oldIsArr && newIsArr && len(na) >= len(oa) && prefixEqual(oa, na) {
		return map[string]any{"$append": na[len(oa):]}
	}
	return new
}

func prefixEqual(old, new []any) bool {
	for i := range old {
		if !reflect.DeepEqual(old[i], new[i]) {
			return false
		}
	}
	return true
}

// applyDelta folds delta into base in place and returns the new value.
func applyDelta(base, delta any) any {
	switch d := delta.(type) {
	case map[string]any:
		if v, ok := d["$append"]; ok && len(d) == 1 {
			b, ok := base.([]any)
			if !ok {
				return v
			}
			return append(b, v.([]any)...)
		}
		b, ok := base.(map[string]any)
		if !ok {
			b = map[string]any{}
		}
		for k, dv := range d {
			if dv == nil {
				delete(b, k)
				continue
			}
			b[k] = applyDelta(b[k], dv)
		}
		return b
	default:
		return delta
	}
}

// marshalAny deterministic marshals a decoded value back to JSON.
func marshalAny(v any) ([]byte, error) { return json.Marshal(v) }

// fromAnySlice converts a decoded value tree back into a typed slice.
func fromAnySlice[T any](v any) ([]T, error) {
	if v == nil {
		return []T{}, nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var out []T
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = []T{}
	}
	return out, nil
}
