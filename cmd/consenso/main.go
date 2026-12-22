//go:build js && wasm

// Comando consenso expone la simulación de Raft a JavaScript.
package main

import (
	"syscall/js"

	"github.com/LuchoAGN/labs/internal/raft"
)

// window es cuántas entradas del registro se muestran por nodo.
const window = 10

type object = map[string]any

var cluster = raft.New(5, 1)

func main() {
	api := object{
		"reset": js.FuncOf(func(_ js.Value, a []js.Value) any {
			cluster = raft.New(5, uint64(a[0].Int()))
			return nil
		}),
		"step": js.FuncOf(func(_ js.Value, a []js.Value) any {
			for range a[0].Int() {
				cluster.Step()
			}
			return nil
		}),
		"crash": js.FuncOf(func(_ js.Value, a []js.Value) any {
			cluster.Crash(a[0].Int())
			return nil
		}),
		"restart": js.FuncOf(func(_ js.Value, a []js.Value) any {
			cluster.Restart(a[0].Int())
			return nil
		}),
		"partition": js.FuncOf(func(_ js.Value, a []js.Value) any {
			ids := make([]int, len(a))
			for i, v := range a {
				ids[i] = v.Int()
			}
			cluster.Partition(ids...)
			return nil
		}),
		"heal": js.FuncOf(func(js.Value, []js.Value) any {
			cluster.Heal()
			return nil
		}),
		"propose": js.FuncOf(func(_ js.Value, a []js.Value) any {
			return cluster.Propose(a[0].Int(), a[1].String())
		}),
		"state": js.FuncOf(func(js.Value, []js.Value) any { return state() }),
	}
	js.Global().Set("consenso", js.ValueOf(api))
	select {}
}

func state() any {
	longest := 0
	for _, n := range cluster.Nodes {
		longest = max(longest, len(n.Log))
	}
	first := max(0, longest-window)

	nodes := make([]any, len(cluster.Nodes))
	for i, n := range cluster.Nodes {
		log := []any{}
		for at := first; at < len(n.Log); at++ {
			log = append(log, object{"term": n.Log[at].Term, "cmd": n.Log[at].Cmd})
		}
		nodes[i] = object{
			"alive": n.Alive, "role": int(n.Role), "term": n.Term,
			"commit": n.Commit, "log": log, "side": cluster.Side(i),
			"waitFrom": n.ElectionStart, "waitTo": n.ElectionAt,
		}
	}

	messages := make([]any, len(cluster.Inflight))
	for i, m := range cluster.Inflight {
		messages[i] = object{
			"type": int(m.Type), "from": m.From, "to": m.To,
			"sent": m.SentAt, "arrives": m.DeliverAt, "ok": m.OK,
			"data": len(m.Entries) > 0, "blocked": !cluster.Connected(m.From, m.To),
		}
	}

	events := []any{}
	for _, e := range cluster.DrainEvents() {
		events = append(events, object{
			"kind": int(e.Kind), "node": e.Node, "term": e.Term, "cmd": e.Cmd,
		})
	}

	return object{
		"now": cluster.Now, "quorum": cluster.Quorum(), "split": cluster.Split(),
		"first": first, "nodes": nodes, "messages": messages, "events": events,
	}
}
