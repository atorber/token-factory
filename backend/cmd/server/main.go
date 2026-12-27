package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

func main() {
	port := envOr("PORT", "8080")
	dataFile := envOr("DATA_FILE", filepath.Join("..", "data", "state.json"))
	objectDir := envOr("OBJECT_DIR", filepath.Join("..", "data", "objects"))
	webDistDir := envOr("WEB_DIST_DIR", filepath.Join("..", "web", "dist"))
	jwtSecret := envOr("JWT_SECRET", "token-factory-local-dev-secret-2026")

	st, err := store.New(dataFile)
	if err != nil {
		log.Fatalf("failed to initialize store: %v", err)
	}

	authMgr := auth.NewManager(jwtSecret)
	broker := sse.NewBroker()
	compProvider := compute.NewMockProvider(st)
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	wk := worker.New(st, compProvider, broker, objectDir)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	wk.Start(ctx)

	srv := api.NewServer(st, authMgr, compProvider, meterEngine, gw, wk, broker, webDistDir)
	httpServer := &http.Server{
		Addr:              ":" + port,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		log.Printf("Token Factory Server listening on http://localhost:%s", port)
		log.Printf("  Control Plane API : http://localhost:%s/api/v1/*", port)
		log.Printf("  OpenAI Gateway    : http://localhost:%s/v1/chat/completions", port)
		log.Printf("  Demo Accounts     : admin/admin123 (平台运营), guosen/guosen123 (国信证券), cmb/cmb123 (招商银行)")
		log.Printf("  Demo API Key      : %s", store.DemoGuosenAPIKey)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	log.Println("Shutting down Token Factory Server...")
	cancel()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = httpServer.Shutdown(shutdownCtx)
	_ = st.Flush()
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
