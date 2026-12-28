package store

import (
	"bytes"
	"encoding/json"
	"reflect"

	"token-factory/internal/platform"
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

// ---- M5 hot-path raw structural diff ----
//
// rawJSONDelta produces the same delta shape as computeDelta (nested objects,
// {"$append": tail} for append-only arrays, verbatim new value otherwise) but
// works on raw JSON bytes: unchanged object keys and append prefixes are compared
// with bytes.Equal without decoding into any-trees, and numbers pass through
// verbatim. This removes the O(state) decodeAny + reflect.DeepEqual cost from the
// per-commit path while remaining byte-compatible with applyDelta.

func firstNonSpaceIdx(b []byte) int {
	for i, c := range b {
		switch c {
		case ' ', '\n', '\t', '\r':
			continue
		}
		return i
	}
	return len(b)
}

func appendWrap(tail []byte) json.RawMessage {
	out := make([]byte, 0, len(tail)+12)
	out = append(out, `{"$append":`...)
	out = append(out, tail...)
	out = append(out, '}')
	return out
}

// jsonMember is a top-level object member addressed by byte offsets into the
// containing JSON document (no decoding, no copying).
type jsonMember struct {
	keyStart, keyEnd int // includes surrounding quotes
	valStart, valEnd int
}

type jsonScanner struct{ b []byte }

func (s jsonScanner) skipWS(i int) int {
	for i < len(s.b) {
		switch s.b[i] {
		case ' ', '\n', '\t', '\r':
			i++
		default:
			return i
		}
	}
	return i
}

func (s jsonScanner) skipString(i int) int {
	i++
	for i < len(s.b) {
		switch s.b[i] {
		case '\\':
			i += 2
		case '"':
			return i + 1
		default:
			i++
		}
	}
	return i
}

func (s jsonScanner) skipValue(i int) int {
	i = s.skipWS(i)
	if i >= len(s.b) {
		return i
	}
	switch s.b[i] {
	case '"':
		return s.skipString(i)
	case '{', '[':
		depth := 0
		for i < len(s.b) {
			switch s.b[i] {
			case '"':
				i = s.skipString(i)
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					return i + 1
				}
			}
			i++
		}
		return i
	default:
		for i < len(s.b) {
			switch s.b[i] {
			case ',', '}', ']', ' ', '\n', '\t', '\r':
				return i
			}
			i++
		}
		return i
	}
}

func (s jsonScanner) members() ([]jsonMember, bool) {
	i := s.skipWS(0)
	if i >= len(s.b) || s.b[i] != '{' {
		return nil, false
	}
	i++
	var out []jsonMember
	for {
		i = s.skipWS(i)
		if i >= len(s.b) {
			return nil, false
		}
		if s.b[i] == '}' {
			return out, true
		}
		if s.b[i] == ',' {
			i++
			continue
		}
		ks := i
		i = s.skipString(i)
		ke := i
		i = s.skipWS(i)
		if i < len(s.b) && s.b[i] == ':' {
			i++
		}
		i = s.skipWS(i)
		vs := i
		i = s.skipValue(i)
		out = append(out, jsonMember{ks, ke, vs, i})
	}
}

func (s jsonScanner) elements() ([][]byte, bool) {
	i := s.skipWS(0)
	if i >= len(s.b) || s.b[i] != '[' {
		return nil, false
	}
	i++
	var out [][]byte
	for {
		i = s.skipWS(i)
		if i >= len(s.b) {
			return nil, false
		}
		if s.b[i] == ']' {
			return out, true
		}
		if s.b[i] == ',' {
			i++
			continue
		}
		vs := i
		i = s.skipValue(i)
		out = append(out, s.b[vs:i])
	}
}

// rawJSONDelta diffs two compact JSON documents using offset spans: unchanged
// object members and append-only array prefixes are compared with bytes.Equal
// without copying or decoding, and only the changed/append tail bytes are emitted.
func rawJSONDelta(old, new []byte) json.RawMessage {
	if bytes.Equal(old, new) {
		return nil
	}
	ot, nt := (jsonScanner{}).valType(old), (jsonScanner{}).valType(new)
	if ot == '{' && nt == '{' {
		om, ok1 := (jsonScanner{old}).members()
		nm, ok2 := (jsonScanner{new}).members()
		if !ok1 || !ok2 {
			return json.RawMessage(new)
		}
		oldByKey := make(map[string]jsonMember, len(om))
		for _, m := range om {
			oldByKey[string(old[m.keyStart:m.keyEnd])] = m
		}
		newKeys := make(map[string]bool, len(nm))
		var buf bytes.Buffer
		buf.WriteByte('{')
		first := true
		write := func(key []byte, val []byte) {
			if !first {
				buf.WriteByte(',')
			}
			first = false
			buf.Write(key)
			buf.WriteByte(':')
			buf.Write(val)
		}
		for _, m := range nm {
			newKeys[string(new[m.keyStart:m.keyEnd])] = true
			ov, ok := oldByKey[string(new[m.keyStart:m.keyEnd])]
			if !ok {
				write(new[m.keyStart:m.keyEnd], new[m.valStart:m.valEnd])
				continue
			}
			ovb := old[ov.valStart:ov.valEnd]
			nvb := new[m.valStart:m.valEnd]
			if bytes.Equal(ovb, nvb) {
				continue
			}
			if sub := rawJSONDelta(ovb, nvb); sub != nil {
				write(new[m.keyStart:m.keyEnd], sub)
			} else {
				write(new[m.keyStart:m.keyEnd], nvb)
			}
		}
		for _, m := range om {
			if !newKeys[string(old[m.keyStart:m.keyEnd])] {
				write(old[m.keyStart:m.keyEnd], []byte("null"))
			}
		}
		if first {
			return nil
		}
		buf.WriteByte('}')
		return buf.Bytes()
	}
	if ot == '[' && nt == '[' {
		oa, ok1 := (jsonScanner{old}).elements()
		na, ok2 := (jsonScanner{new}).elements()
		if ok1 && ok2 && len(na) >= len(oa) {
			prefix := true
			for i := range oa {
				if !bytes.Equal(oa[i], na[i]) {
					prefix = false
					break
				}
			}
			if prefix {
				var buf bytes.Buffer
				buf.WriteString(`{"$append":[`)
				for i := len(oa); i < len(na); i++ {
					if i > len(oa) {
						buf.WriteByte(',')
					}
					buf.Write(na[i])
				}
				buf.WriteString(`]}`)
				return buf.Bytes()
			}
		}
		if ok1 && ok2 {
			var buf bytes.Buffer
			buf.WriteByte('[')
			for i, e := range na {
				if i > 0 {
					buf.WriteByte(',')
				}
				buf.Write(e)
			}
			buf.WriteByte(']')
			return buf.Bytes()
		}
	}
	return json.RawMessage(new)
}

// valType returns the first non-whitespace byte (JSON value kind), or 0.
func (s jsonScanner) valType(b []byte) byte {
	i := s.skipWS(0)
	if i >= len(b) {
		return 0
	}
	return b[i]
}

// receiptsDelta / inboxDelta: these indexes are append-only through the store's
// own write paths (clone + append), so growth is emitted as a tail append.
func receiptsDelta(old, new []platform.Receipt) json.RawMessage {
	switch {
	case len(new) > len(old):
		if b, err := json.Marshal(new[len(old):]); err == nil {
			return appendWrap(b)
		}
	case len(new) == len(old):
		return nil
	}
	if b, err := json.Marshal(new); err == nil {
		return b
	}
	return nil
}

func inboxDelta(old, new []platform.Inbox) json.RawMessage {
	switch {
	case len(new) > len(old):
		if b, err := json.Marshal(new[len(old):]); err == nil {
			return appendWrap(b)
		}
	case len(new) == len(old):
		return nil
	}
	if b, err := json.Marshal(new); err == nil {
		return b
	}
	return nil
}

// outboxDelta: events append and Ack mutates Delivered in place, so it checks
// the common prefix for in-place changes before emitting an append.
func outboxDelta(old, new []platform.Outbox) json.RawMessage {
	switch {
	case len(new) > len(old):
		prefix := true
		for i := range old {
			if !sameOutbox(old[i], new[i]) {
				prefix = false
				break
			}
		}
		if prefix {
			if b, err := json.Marshal(new[len(old):]); err == nil {
				return appendWrap(b)
			}
		}
	case len(new) == len(old):
		for i := range old {
			if !sameOutbox(old[i], new[i]) {
				if b, err := json.Marshal(new); err == nil {
					return b
				}
				return nil
			}
		}
		return nil
	}
	if b, err := json.Marshal(new); err == nil {
		return b
	}
	return nil
}

func sameOutbox(a, b platform.Outbox) bool {
	return a.Delivered == b.Delivered && a.Offset == b.Offset &&
		a.Event.EventID == b.Event.EventID && a.Event.Type == b.Event.Type &&
		a.Event.SchemaVersion == b.Event.SchemaVersion &&
		a.Event.FactoryID == b.Event.FactoryID && a.Event.TenantID == b.Event.TenantID &&
		a.Event.AggregateID == b.Event.AggregateID && a.Event.Revision == b.Event.Revision &&
		a.Event.OccurredAt == b.Event.OccurredAt && a.Event.TraceID == b.Event.TraceID &&
		bytes.Equal(a.Event.Payload, b.Event.Payload)
}
