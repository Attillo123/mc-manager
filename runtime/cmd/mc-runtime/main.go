package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"mc-manager/runtime/internal/instance"
)

func handler(token string, managers ...*instance.Manager) http.Handler {
	var native *instance.Manager
	if len(managers) > 0 {
		native = managers[0]
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		capabilities := []string{"health"}
		if native != nil {
			capabilities = append(capabilities, "instances", "install", "lifecycle", "restart", "realtime", "console", "logs", "players", "whitelist", "gamerules", "backup", "restore", "files")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"service": "mc-runtime", "api_version": "v1", "status": "ok",
			"capabilities": capabilities,
		})
	})
	if native != nil {
		native.Routes(mux)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/") && subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("WWW-Authenticate", "Bearer")
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":"UNAUTHORIZED"}}`))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func main() {
	token := os.Getenv("MC_RUNTIME_TOKEN")
	if len(token) < 32 || strings.TrimSpace(token) != token || strings.ContainsAny(token, "\r\n") {
		log.Fatal("MC_RUNTIME_TOKEN must contain at least 32 characters without surrounding whitespace")
	}
	address := os.Getenv("MC_RUNTIME_LISTEN")
	if address == "" {
		address = "127.0.0.1:8090"
	}
	var native *instance.Manager
	if data := os.Getenv("MC_RUNTIME_DATA"); data != "" {
		var err error
		native, err = instance.New(data, os.Getenv("MC_RUNTIME_JAVA"), filepath.SplitList(os.Getenv("MC_RUNTIME_EXTRA_JAVA"))...)
		if err != nil {
			log.Fatal("native runtime configuration or data recovery failed")
		}
	}
	server := &http.Server{
		Addr: address, Handler: handler(token, native), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 120 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		<-ctx.Done()
		if native != nil {
			_ = native.Close()
		}
		shutdown, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = server.Shutdown(shutdown)
	}()
	log.Print("mc-runtime starting")
	failed := false
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		failed = true
		log.Print("mc-runtime listener failed")
		cancel()
	}
	<-finished
	if failed {
		os.Exit(1)
	}
}
