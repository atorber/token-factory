package gateway

import (
	"bytes"
	"io"
	"net/http"
)

// JSON and the SSE completion marker are released only after the commit.
// Deltas remain live. Once a stream has started HTTP status cannot change.
type pendingResponse struct {
	http.ResponseWriter
	body    bytes.Buffer
	status  int
	started bool
}

func (p *pendingResponse) WriteHeader(code int) { p.status = code }
func (p *pendingResponse) Write(b []byte) (int, error) {
	if p.Header().Get("Content-Type") == "text/event-stream" && !bytes.Contains(b, []byte("data: [DONE]")) && p.body.Len() == 0 {
		p.started = true
		return p.ResponseWriter.Write(b)
	}
	return p.body.Write(b)
}
func (p *pendingResponse) Flush() {
	if f, ok := p.ResponseWriter.(http.Flusher); ok && p.started {
		f.Flush()
	}
}
func (p *pendingResponse) finish() {
	if p.status != 0 && !p.started {
		p.ResponseWriter.WriteHeader(p.status)
	}
	_, _ = p.body.WriteTo(p.ResponseWriter)
}
func (p *pendingResponse) fail() {
	if p.started {
		_, _ = io.WriteString(p.ResponseWriter, "data: {\"error\":{\"type\":\"unavailable\",\"message\":\"commit failed\"}}\n\n")
		p.Flush()
		return
	}
	writeOpenAIError(p.ResponseWriter, 503, "commit failed", "unavailable")
}
