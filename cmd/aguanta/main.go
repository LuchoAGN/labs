//go:build js && wasm

// Comando aguanta expone la simulación de carga a JavaScript.
package main

import (
	"syscall/js"

	"github.com/LuchoAGN/labs/internal/load"
)

type object = map[string]any

var sim = load.New(1)

func main() {
	js.Global().Set("aguanta", js.ValueOf(object{
		"reset": js.FuncOf(func(_ js.Value, a []js.Value) any {
			sim = load.New(uint64(a[0].Int()))
			return nil
		}),
		"step": js.FuncOf(func(_ js.Value, a []js.Value) any {
			for range a[0].Int() {
				sim.Step()
			}
			return nil
		}),
		"traffic": js.FuncOf(func(_ js.Value, a []js.Value) any {
			sim.Traffic = min(max(a[0].Int(), 0), 3000)
			return nil
		}),
		"defend": js.FuncOf(func(_ js.Value, a []js.Value) any {
			d := a[0]
			sim.Defenses = load.Defenses{
				Servers:      min(max(d.Get("servers").Int(), 1), load.MaxServers),
				Cache:        d.Get("cache").Bool(),
				RateLimit:    d.Get("rateLimit").Bool(),
				BoundedQueue: d.Get("boundedQueue").Bool(),
				Backoff:      d.Get("backoff").Bool(),
			}
			return nil
		}),
		"state": js.FuncOf(func(js.Value, []js.Value) any { return state() }),
	}))
	select {}
}

func state() any {
	busy, slots := sim.Busy()
	db, dbSlots := sim.Database()
	samples := []any{}
	for _, x := range sim.DrainSamples() {
		samples = append(samples, object{
			"second": x.Second, "arrived": x.Arrived, "retried": x.Retried,
			"ok": x.OK, "rejected": x.Rejected, "timedOut": x.TimedOut,
			"p50": x.P50, "p95": x.P95,
		})
	}
	return object{
		"waiting": sim.Waiting(), "busy": busy, "slots": slots,
		"wasted": sim.Wasted(), "db": db, "dbSlots": dbSlots, "samples": samples,
	}
}
