// reqlog: a pass-through proxy that writes every request it forwards, with
// its headers and body, as one JSON line to a file. A short-lived debugging
// aid for Kutup's edge (docs/self-hosting.md, "Logging every request"): Koru
// sends the backend and frontend traffic through it (KORU_BACKEND,
// KORU_FRONTEND), and it passes everything on unchanged, streaming and
// WebSocket upgrades included.
//
// The file holds what users send, sign-in tokens and cookies included: it
// is as sensitive as a password database. It is written 0600, and the
// logger stops writing (and keeps forwarding) once the file reaches
// REQLOG_MAX_BYTES.
//
// Settings:
//
//	REQLOG_ROUTES       listen=upstream pairs, comma-separated, e.g.
//	                    ":3001=http://backend:3000,:3002=http://frontend:80"
//	REQLOG_FILE         the log file (default /log/requests.jsonl)
//	REQLOG_MAX_BYTES    stop writing at this size (default 1 GiB)
//	REQLOG_BODY_BYTES   the most of one body kept, in memory until the
//	                    request ends (default 16 MiB); a longer body is
//	                    forwarded whole and its length recorded
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type entry struct {
	Time       string              `json:"time"`
	Listener   string              `json:"listener"`
	Client     string              `json:"client"`
	Method     string              `json:"method"`
	Host       string              `json:"host"`
	URI        string              `json:"uri"`
	Proto      string              `json:"proto"`
	Headers    map[string][]string `json:"headers"`
	BodyBytes  int64               `json:"body_bytes"`
	Body       *string             `json:"body,omitempty"`
	BodyBase64 *string             `json:"body_base64,omitempty"`
	BodyCut    bool                `json:"body_truncated,omitempty"`
	Status     int                 `json:"status"`
	DurationMs int64               `json:"duration_ms"`
	Upgrade    bool                `json:"upgrade,omitempty"`
}

// sink appends lines to the file until it reaches its limit.
type sink struct {
	mu      sync.Mutex
	f       *os.File
	size    int64
	max     int64
	stopped bool
}

func (s *sink) write(e *entry) {
	line, err := json.Marshal(e)
	if err != nil {
		return
	}
	line = append(line, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped {
		return
	}
	if s.size+int64(len(line)) > s.max {
		s.stopped = true
		note := []byte(`{"reqlog":"stopped: the file reached REQLOG_MAX_BYTES; requests are still forwarded"}` + "\n")
		if s.size+int64(len(note)) <= s.max {
			n, _ := s.f.Write(note)
			s.size += int64(n)
		}
		log.Printf("reqlog: %s reached %d bytes; no more lines are written", s.f.Name(), s.max)
		return
	}
	n, _ := s.f.Write(line)
	s.size += int64(n)
}

// capture keeps the first `limit` bytes of a body as it is read, and counts
// all of them.
type capture struct {
	rc    io.ReadCloser
	buf   bytes.Buffer
	limit int
	total int64
	cut   bool
}

func (c *capture) Read(p []byte) (int, error) {
	n, err := c.rc.Read(p)
	if n > 0 {
		c.total += int64(n)
		if room := c.limit - c.buf.Len(); room > 0 {
			keep := n
			if keep > room {
				keep = room
				c.cut = true
			}
			c.buf.Write(p[:keep])
		} else {
			c.cut = true
		}
	}
	return n, err
}

func (c *capture) Close() error { return c.rc.Close() }

// recorder notes the status the upstream answered with, and lets a
// WebSocket upgrade take the connection over.
type recorder struct {
	http.ResponseWriter
	status int
}

func (r *recorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func envInt(name string, def int64) int64 {
	if v := os.Getenv(name); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			return n
		}
		log.Fatalf("reqlog: %s must be a positive number of bytes", name)
	}
	return def
}

func main() {
	routes := os.Getenv("REQLOG_ROUTES")
	if routes == "" {
		log.Fatal("reqlog: set REQLOG_ROUTES, e.g. :3001=http://backend:3000")
	}
	path := os.Getenv("REQLOG_FILE")
	if path == "" {
		path = "/log/requests.jsonl"
	}
	maxBytes := envInt("REQLOG_MAX_BYTES", 1<<30)
	bodyBytes := int(envInt("REQLOG_BODY_BYTES", 16<<20))

	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		log.Fatalf("reqlog: %v", err)
	}
	info, _ := f.Stat()
	out := &sink{f: f, size: info.Size(), max: maxBytes, stopped: info.Size() >= maxBytes}

	var wg sync.WaitGroup
	for _, pair := range strings.Split(routes, ",") {
		listen, upstream, ok := strings.Cut(strings.TrimSpace(pair), "=")
		target, err := url.Parse(upstream)
		if !ok || err != nil || target.Host == "" {
			log.Fatalf("reqlog: %q is not listen=upstream", pair)
		}
		proxy := httputil.NewSingleHostReverseProxy(target)
		proxy.FlushInterval = -1 // stream answers as they come
		base := proxy.Director
		// Keep the Host the client asked for: the frontend serves one app per name.
		proxy.Director = func(r *http.Request) { host := r.Host; base(r); r.Host = host }
		listener := listen
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			e := &entry{
				Time:     start.UTC().Format(time.RFC3339Nano),
				Listener: listener,
				Client:   r.Header.Get("X-Real-IP"),
				Method:   r.Method,
				Host:     r.Host,
				URI:      r.RequestURI,
				Proto:    r.Proto,
				Headers:  r.Header.Clone(),
				Upgrade:  strings.EqualFold(r.Header.Get("Connection"), "upgrade") || r.Header.Get("Upgrade") != "",
			}
			if e.Client == "" {
				e.Client = r.RemoteAddr
			}
			var body *capture
			if r.Body != nil && r.Body != http.NoBody {
				body = &capture{rc: r.Body, limit: bodyBytes}
				r.Body = body
			}
			// A WebSocket lasts as long as its connection (hours, for Chat):
			// its line is written when it starts, with no status (the 101 goes
			// out on the taken-over connection, not through WriteHeader).
			if e.Upgrade {
				out.write(e)
				proxy.ServeHTTP(w, r)
				return
			}
			rec := &recorder{ResponseWriter: w, status: http.StatusOK}
			proxy.ServeHTTP(rec, r)
			e.Status = rec.status
			e.DurationMs = time.Since(start).Milliseconds()
			if body != nil {
				e.BodyBytes = body.total
				e.BodyCut = body.cut
				raw := body.buf.Bytes()
				if len(raw) > 0 {
					if utf8.Valid(raw) {
						s := string(raw)
						e.Body = &s
					} else {
						s := base64.StdEncoding.EncodeToString(raw)
						e.BodyBase64 = &s
					}
				}
			}
			out.write(e)
		})
		server := &http.Server{Addr: listen, Handler: handler, ReadHeaderTimeout: 30 * time.Second}
		wg.Add(1)
		go func() {
			defer wg.Done()
			log.Printf("reqlog: %s -> %s, writing %s (stops at %d bytes)", listener, target, path, maxBytes)
			log.Fatal(server.ListenAndServe())
		}()
	}
	wg.Wait()
}
