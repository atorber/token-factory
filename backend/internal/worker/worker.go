package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"time"

	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

// Engine runs asynchronous background loops (telemetry ticks, deployment lifecycle, batch job execution).
// Later splittable into dedicated worker processes backed by Kafka/RabbitMQ + MinIO.
type Engine struct {
	st        *store.Store
	provider  compute.Provider
	broker    *sse.Broker
	objectDir string
}

func New(st *store.Store, provider compute.Provider, broker *sse.Broker, objectDir string) *Engine {

	return &Engine{
		st:        st,
		provider:  provider,
		broker:    broker,
		objectDir: objectDir,
	}
}

func (e *Engine) Start(ctx context.Context) <-chan struct{} {
	done := make(chan struct{})
	go func() { defer close(done); e.runLoop(ctx) }()
	return done
}

func (e *Engine) runLoop(ctx context.Context) {
	telemetryTicker := time.NewTicker(4 * time.Second)
	jobTicker := time.NewTicker(3 * time.Second)
	flushTicker := time.NewTicker(30 * time.Second)
	defer telemetryTicker.Stop()
	defer jobTicker.Stop()
	defer flushTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-telemetryTicker.C:
			e.provider.TickTelemetry()
			var capSnap []domain.CapacityRecord
			e.st.Read(func(st *store.State) {
				capSnap = append([]domain.CapacityRecord(nil), st.Capacity...)
			})
			e.broker.Publish("telemetry.tick", map[string]any{
				"capacity": capSnap,
				"time":     domain.NowTimeStr(),
			})
		case <-jobTicker.C:
			e.advanceDeployments()
			e.advanceBatchJobs()
		case <-flushTicker.C:
			if err := e.st.Checkpoint(); err != nil {
				log.Print("worker checkpoint failed")
			}
		}
	}
}

var errIdle = errors.New("no work")

func (e *Engine) advanceDeployments() {
	var changed []domain.Deployment
	if err := e.st.Mutate(func(st *store.State) error {
		for i := range st.Deployments {
			d := &st.Deployments[i]
			if d.Status != "deploying" {
				continue
			}
			// Progress through realistic startup steps based on log count
			n := len(d.Logs)
			ts := domain.NowTimeStr()
			switch {
			case n < 4:
				d.Logs = append(d.Logs, fmt.Sprintf("[%s] Loading %s (%s) weights... 65%%", ts, d.ModelName, d.Quant))
			case n == 4:
				d.Logs = append(d.Logs, fmt.Sprintf("[%s] KV Cache initialized, Uvicorn running on http://0.0.0.0:8000", ts))
			default:
				d.Logs = append(d.Logs, fmt.Sprintf("[%s] Health check passed ✓ Deployment is now running", ts))
				d.Status = "running"
				for j := range st.Models {
					if st.Models[j].ID == d.ModelID {
						st.Models[j].DeployCount++
						st.Models[j].Status = "deployed"
					}
				}
			}
			changed = append(changed, *d)
		}
		if len(changed) == 0 {
			return errIdle
		}
		return nil
	}); err != nil {
		if !errors.Is(err, errIdle) {
			log.Print("worker commit failed")
		}
		return
	}
	for _, d := range changed {
		d.EnvVars = nil
		e.broker.Publish("deployment.updated", d)
	}
}

func (e *Engine) advanceBatchJobs() {
	var updated []domain.BatchJob
	if err := e.st.Mutate(func(st *store.State) error {
		for i := range st.Batches {
			b := &st.Batches[i]
			if b.Status == "queued" {
				b.Status = "running"
				b.RunningItems = min(b.TotalItems, max(1, b.Concurrency*10))
				b.ETA = "计算中"
				updated = append(updated, *b)
				continue
			}
			if b.Status != "running" {
				continue
			}
			// Only rapidly advance small/user-submitted batches or smoothly advance seeded large batches
			step := max(1, b.TotalItems/20)
			if b.TotalItems > 100000 {
				step = b.TotalItems / 200
			}
			rem := b.TotalItems - b.DoneItems - b.FailedItems
			if rem <= 0 {
				b.Status = "done"
				b.RunningItems = 0
				b.ETA = "-"
				file, err := e.writeBatchOutput(b)
				if err != nil {
					return err
				}
				b.OutputFile = file
				updated = append(updated, *b)
				continue
			}
			inc := min(rem, step)
			b.DoneItems += inc
			b.RunningItems = min(b.TotalItems-b.DoneItems-b.FailedItems, b.Concurrency*10)
			b.ActualCost = math.Round((b.EstimatedCost*float64(b.DoneItems)/float64(max(1, b.TotalItems)))*100) / 100
			if b.DoneItems+b.FailedItems >= b.TotalItems {
				b.Status = "done"
				b.RunningItems = 0
				b.ETA = "-"
				file, err := e.writeBatchOutput(b)
				if err != nil {
					return err
				}
				b.OutputFile = file
			} else {
				pctLeft := float64(b.TotalItems-b.DoneItems) / float64(max(1, b.TotalItems))
				b.ETA = fmt.Sprintf("约 %.0f 分钟", math.Max(1, pctLeft*60))
			}
			updated = append(updated, *b)
		}
		if len(updated) == 0 {
			return errIdle
		}
		return nil
	}); err != nil {
		if !errors.Is(err, errIdle) {
			log.Print("worker commit failed")
		}
		return
	}
	for _, b := range updated {
		b.SamplePrompts = nil
		e.broker.PublishScoped(sse.ScopeFor(b.TenantID), "batch.updated", b)
	}
}

func (e *Engine) writeBatchOutput(b *domain.BatchJob) (string, error) {
	filename := fmt.Sprintf("%s_output.jsonl", b.ID)
	fullPath := filepath.Join(e.objectDir, filename)
	f, err := os.CreateTemp(e.objectDir, ".output-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())

	prompts := b.SamplePrompts
	if len(prompts) == 0 {
		prompts = []string{"示例任务记录 #1", "示例任务记录 #2", "示例任务记录 #3"}
	}
	enc := json.NewEncoder(f)
	for idx, p := range prompts {
		if err := enc.Encode(map[string]any{
			"custom_id": fmt.Sprintf("req-%04d", idx+1),
			"batch_id":  b.ID,
			"model":     b.ModelName,
			"input":     p,
			"output":    fmt.Sprintf("[%s 批量推理结果] 已完成对「%s」的结构化分析与摘要生成。", b.ModelName, p),
			"usage":     map[string]int{"prompt_tokens": 128, "completion_tokens": 64},
			"status":    "completed",
		}); err != nil {
			return "", errors.Join(err, f.Close())
		}
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return "", err
	}
	return filename, os.Rename(f.Name(), fullPath)
}

func (e *Engine) OutputFilePath(filename string) string {
	return filepath.Join(e.objectDir, filepath.Base(filename))
}
